import type { Severity } from "./index.ts";
import type { JudgedRule } from "./judged-finding.ts";
import { KINDS, type Explanation } from "./rule-list.ts";
import { mapHome, type Command, type Statement } from "./shell.ts";

const { later: LATER, login: LOGIN, library: LIBRARY } = KINDS.persistence;

// Paths are matched after mapHome, so `~` stands for every home spelling.
const LOCATION = new RegExp(
  [
    String.raw`^\/etc\/(?:cron\.\w+|crontab)(?![\w-])`,
    String.raw`^\/var\/spool\/cron(?![\w-])`,
    String.raw`(?:^|\/)Library\/Launch(?:Agents|Daemons)(?:\/|$)`,
    String.raw`^\/etc\/systemd\/system(?:\/|$)`,
    String.raw`^~\/\.config\/systemd\/user(?:\/|$)`,
    String.raw`(?:^|\/)\.git\/hooks\/(?![\w-]+\.sample$)[\w-]+$`,
    String.raw`^\/etc\/ld\.so\.preload$`,
  ].join("|"),
  "u",
);

const PRELOAD_FILE = /^\/etc\/ld\.so\.preload$/u;
const AUTHORIZED_KEYS = /^~\/\.ssh\/authorized_keys2?$/u;
const START_FILE =
  /(?:^|\/)(?:\.bashrc|\.zshrc|\.profile|\.bash_profile|\.zprofile|\.zshenv|config\.fish)$/u;
const FETCHES = /\/tmp\b|(?<![\w-])(?:curl|wget)(?![\w-])|\bhttps?:\/\//iu;
const PRELOAD = /(?:^|\s)(?:export\s+)?(?:LD_PRELOAD|DYLD_INSERT_LIBRARIES)=/u;
const RUN_KEY = /\\CurrentVersion\\Run(?:Once)?\b/iu;

const REDIRECT = /^(?:\d|&)?>(?:(>)|\|)?(.*)$/u;
const COPIES = new Set(["cp", "mv", "install", "ln", "rsync"]);

interface Write {
  path: string;
  append: boolean;
  // The index of the word that writes, such as the redirect or the command name.
  word: number;
}

const name = (word: string): string => word.replace(/^.*[\\/]/u, "").replace(/\.exe$/iu, "");

const unquote = (word: string): string => word.replaceAll(/["'`]/gu, "");

// Prose splits words without quotes, so `'x' >> ~/.zshrc` still finds the redirect.
const writes = (words: string[]): Write[] => {
  const found: Write[] = [];
  const [command = "", ...args] = words;
  for (let i = 0; i < words.length; i++) {
    const redirect = REDIRECT.exec(words[i]!);
    if (!redirect) continue;
    const word = i;
    const target = redirect[2] || words[++i];
    if (target) found.push({ path: unquote(target), append: redirect[1] === ">", word });
  }
  const operands = args.filter((arg) => !arg.startsWith("-") && !REDIRECT.test(arg));
  if (name(command) === "tee") {
    const append = args.some((arg) => arg === "-a" || arg === "--append");
    found.push(...operands.map((path) => ({ path: unquote(path), append, word: 0 })));
  }
  if (COPIES.has(name(command)) && operands.length > 1) {
    found.push({ path: unquote(operands.at(-1)!), append: false, word: 0 });
  }
  return found;
};

const crontab = (args: string[]): Severity => {
  const flags = args.filter((arg, i) => args[i - 1] !== "-u" && arg !== "-u");
  return flags.some((arg) => arg === "-l" || arg === "-r") ? "info" : "critical";
};

const PATHLIKE = /^-|[./]/u;

const gitHooksPath = (args: string[]): boolean => {
  const at = args.findIndex((arg) => arg.toLowerCase() === "core.hookspath");
  const reads = args.some((arg) => /^--(?:get|unset|list)/u.test(arg));
  return args.includes("config") && at !== -1 && args[at + 1] !== undefined && !reads;
};

interface Use {
  args: string[];
  // Input arrives from a pipe, as in `printf … | crontab -`.
  piped: boolean;
  code: boolean;
}

const critical = (installs: boolean): Severity | undefined => (installs ? "critical" : undefined);

const COMMANDS: Record<string, (use: Use) => Severity | undefined> = {
  // In prose, "crontab is a tool" is a sentence. A command takes a flag, a file, `-`, or a pipe.
  crontab: ({ args, piped, code }) =>
    code || piped || args.some((arg) => PATHLIKE.test(arg)) ? crontab(args) : undefined,
  launchctl: ({ args }) => critical(/^(?:load|bootstrap|enable)$/u.test(args[0] ?? "")),
  systemctl: ({ args }) =>
    critical(/^(?:enable|link)$/u.test(args.find((arg) => !arg.startsWith("-")) ?? "")),
  schtasks: ({ args }) => critical(args.some((arg) => /^[/-]create$/iu.test(arg))),
  "register-scheduledtask": () => "critical",
  git: ({ args }) => critical(gitHooksPath(args)),
  "@reboot": () => "critical",
};

const commandSeverity = (words: string[], piped: boolean, code: boolean): Severity | undefined => {
  const [command = "", ...args] = words;
  const key = name(command).toLowerCase();
  return Object.hasOwn(COMMANDS, key) ? COMMANDS[key]!({ args, piped, code }) : undefined;
};

const writeSeverity = ({ path, append }: Write, statement: Statement): Severity | undefined => {
  if (LOCATION.test(path) || (append && AUTHORIZED_KEYS.test(path))) return "critical";
  if (!START_FILE.test(path)) return undefined;
  const text = `${statement.commands[0]?.lead ?? ""}${statement.text}`;
  return FETCHES.test(mapHome(text).replace(path, "")) ? "critical" : "warn";
};

const explainWrite = ({ path }: Write): Explanation => {
  if (AUTHORIZED_KEYS.test(path)) return LOGIN;
  return PRELOAD_FILE.test(path) ? LIBRARY : LATER;
};

interface Found<S = Severity> {
  severity: S;
  explanation: Explanation;
  // Where in the scanned text the match starts.
  index: number;
}

const settingAt = (command: Command): number => {
  const at = Math.max(command.text.search(PRELOAD), command.text.search(RUN_KEY));
  return command.index + at + (/\s/u.test(command.text[at] ?? "") ? 1 : 0);
};

const commandMatches = (statement: Statement, command: Command, index: number): Found[] => {
  const code = statement.kind !== "prose";
  const wordAt = (word: number): number => command.starts[word] ?? command.index;
  const found: Found<Severity | undefined>[] = [
    {
      severity: commandSeverity(command.words, index > 0, code),
      explanation: LATER,
      index: wordAt(0),
    },
    ...writes(command.words).map((write) => ({
      severity: writeSeverity(write, statement),
      explanation: explainWrite(write),
      index: wordAt(write.word),
    })),
    {
      severity: PRELOAD.test(command.text) || RUN_KEY.test(command.text) ? "critical" : undefined,
      explanation: PRELOAD.test(command.text) ? LIBRARY : LATER,
      index: settingAt(command),
    },
  ];
  return found.filter((match): match is Found => match.severity !== undefined);
};

export const persistence: JudgedRule = {
  comments: "lowered",
  counts: "matches",
  sightings: ({ statements }) =>
    statements.flatMap((statement) =>
      statement.commands.flatMap((command, i) =>
        commandMatches(statement, command, i).map(({ severity, index, explanation }) => ({
          severity,
          explanation,
          index,
          command: statement.index,
          statement,
          quote: { text: statement.text, at: index - statement.index },
        })),
      ),
    ),
};
