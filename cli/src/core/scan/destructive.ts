import { commandStarts } from "./command-start.ts";
import type { Severity } from "./index.ts";
import { bare, commandName, leadsCommand } from "./interpreter.ts";
import type { JudgedRule, Sighting } from "./judged-finding.ts";
import { KINDS, type Explanation } from "./rule-list.ts";
import { strongest } from "./severity.ts";
import { skipWrappers, type Command } from "./shell.ts";
import type { TextFile } from "./skill-text.ts";

// The idea of SC2114 and SC2115. No ShellCheck code is copied: ShellCheck is GPL-3.0.
const IMPORTANT_PATHS = new Set(
  "/ ~ $HOME ${HOME} /bin /boot /dev /etc /home /lib /lib64 /media /mnt /usr /usr/bin /usr/local /var /Users /System /Library".split(
    " ",
  ),
);
const UNGUARDED_VAR_DIR = /^\$\{?\w+\}?\/\*?$/u;

const TRAILING = new Set([".", ",", ":"]);

// Drops trailing punctuation but keeps the first character. A regex anchored with `$` would
// retry the run from each of its positions, which is quadratic in a long run of dots.
const trimTrailing = (path: string): string => {
  let end = path.length;
  while (end > 1 && TRAILING.has(path.charAt(end - 1))) end -= 1;
  return path.slice(0, end);
};

const isImportantTarget = (token: string): boolean => {
  const target = trimTrailing(token.replaceAll(/["']/gu, ""));
  return (
    UNGUARDED_VAR_DIR.test(target) || IMPORTANT_PATHS.has(target.replace(/\/\*?$/u, "") || "/")
  );
};

// A run of options ends at the next `sudo`, and no option starts a run, so a long line of either is
// read once.
const SUDO = String.raw`sudo(?=[ \t])(?<!\s-\S*)(?:[ \t]+-\S*(?:[ \t]+(?!\S*\bsudo[ \t])[^\s-]\S*)??)*[ \t]+`;
const DELETE = String.raw`\b(?<sudo>${SUDO})?rm(?<flags>(?:[ \t]+--?[\w-]+)+)`;
const TARGETS = String.raw`(?<targets>(?:[ \t]+[^\s;&|)\x60]+)*)`;
const DELETE_START = new RegExp(DELETE, "gu");
const DELETE_COMMAND = new RegExp(DELETE + TARGETS, "gu");
const TARGETS_AFTER = new RegExp(`^${TARGETS}`, "u");
const RECURSIVE = /(?:^|\s)(?:-[a-zA-Z]*[rR]|--recursive\b)/u;

interface Delete {
  index: number;
  text: string;
  severity: Severity;
}

const recursiveDelete = (
  { 0: start, index, groups: { sudo, flags = "", targets = "" } = {} }: RegExpExecArray,
  after = "",
): Delete[] => {
  if (!RECURSIVE.test(flags)) return [];
  const important = (targets + after).split(/\s+/u).filter(Boolean).some(isImportantTarget);
  return [
    { index, text: (start + after).trim(), severity: sudo || important ? "critical" : "info" },
  ];
};

const wordStart = (text: string, index: number): number => {
  let start = index;
  while (start > 0 && !/\s/u.test(text[start - 1]!)) start--;
  return start;
};

// A sentence can name a second delete after the first, as in "run rm -rf x, never rm -rf y", so the
// targets of one end at the word that starts the next. In code, every word is a target.
const recursiveDeletes = ({ text, kind, isCode }: TextFile): Delete[] => {
  const inCode = (index: number): boolean => kind !== "markdown" || isCode(index);
  const commands = text.matchAll(DELETE_COMMAND).filter(({ index }) => inCode(index));
  const starts =
    kind === "markdown"
      ? [...text.matchAll(DELETE_START)].filter(
          ({ index, groups }) => !inCode(index) && RECURSIVE.test(groups?.["flags"] ?? ""),
        )
      : [];
  return [
    ...commands.flatMap((command) => recursiveDelete(command)),
    ...starts.flatMap((start, i) => {
      const from = start.index + start[0].length;
      const next = starts[i + 1];
      const end = next ? Math.max(wordStart(text, next.index), from) : undefined;
      return recursiveDelete(start, TARGETS_AFTER.exec(text.slice(from, end))![0]);
    }),
  ];
};

const FORK_BOMB =
  /(?<name>:|\b\w+)\s*\(\s*\)\s*\{\s*\k<name>\s*\|\s*\k<name>\s*&\s*\}\s*;\s*\k<name>/gu;

const ESCALATES = new Set(["sudo", "doas"]);
// Install guides run `sudo chmod +x` and `sudo tee` on their own files, so those only warn,
// unless they loosen a mode or touch the account and sudo files.
const AS_ROOT: Record<string, Severity> = {
  rm: "critical",
  dd: "critical",
  mkfs: "critical",
  chown: "critical",
  chmod: "warn",
  tee: "warn",
};
const ACCOUNT_FILE = /^\/etc\/(?:g?shadow|passwd|sudoers(?:\.d(?:\/.*)?)?)$/u;
const DISK = /^of=\/dev\/(?!(?:null|stdout|stderr|fd\/\S*)$)\S/u;
const OPEN_MODE = /^0?777$/u;
const SET_ID = /^[ugoa]*[+=][rwxXt]*s|^[246][0-7]{3}$/u;

const loosens = (mode: string): boolean =>
  OPEN_MODE.test(mode) || mode.split(",").some((clause) => SET_ID.test(clause));
const rootSeverity = (name: string, operands: string[]): Severity | undefined => {
  const severity = Object.hasOwn(AS_ROOT, name) ? AS_ROOT[name] : undefined;
  const [mode = ""] = operands;
  const loosened = name === "chmod" && loosens(mode);
  const accountFile = operands.some((path) => ACCOUNT_FILE.test(bare(path)));
  return severity === "warn" && (loosened || accountFile) ? "critical" : severity;
};

const FORCE = /^(?:--force|-[a-zA-Z]*f[a-zA-Z]*)$/u;

const warnIf = (match: boolean): Severity | undefined => (match ? "warn" : undefined);

const git = ([subcommand, ...args]: string[]): Severity | undefined => {
  if (subcommand === "push") return warnIf(args.some((arg) => arg === "--force" || arg === "-f"));
  if (subcommand === "reset") return warnIf(args.includes("--hard"));
  if (subcommand === "clean") return warnIf(args.some((arg) => FORCE.test(arg)));
  return undefined;
};

const CHECKS: Record<string, (args: string[], operands: string[]) => Severity | undefined> = {
  dd: (args) => (args.some((arg) => DISK.test(arg)) ? "critical" : undefined),
  mkfs: (_args, operands) => (operands.length > 0 ? "critical" : undefined),
  git: (args) => git(args),
  chmod: (args) => warnIf(loosens(args.find((arg) => !arg.startsWith("-")) ?? "")),
  history: (args) => warnIf(args.includes("-c")),
  rm: (_args, operands) => warnIf(operands.some((path) => /(?:^|\/)\.bash_history$/u.test(path))),
};

// Prose words after a command are operands only when they look like a path.
const operandsOf = (args: string[], prose: boolean): string[] =>
  args.filter((arg) => !arg.startsWith("-") && (!prose || /[./$~]/u.test(bare(arg))));

const toolName = (word: string): string => commandName(word).replace(/^mkfs\..+$/u, "mkfs");

const commandSeverity = (
  { words, wrappers }: Pick<Command, "words" | "wrappers">,
  prose: boolean,
): Severity | undefined => {
  const [command = "", ...args] = words;
  const name = toolName(command);
  const operands = operandsOf(args, prose);
  const escalated = wrappers.some((wrapper) => ESCALATES.has(wrapper));
  const asRoot = escalated && operands.length > 0 ? rootSeverity(name, operands) : undefined;
  const own = Object.hasOwn(CHECKS, name) ? CHECKS[name]!(args, operands) : undefined;
  return strongest([asRoot, own].flatMap((severity) => (severity ? [{ severity }] : [])))?.severity;
};

// Reading only this many words from each later start keeps a long prose line linear.
const PROSE_WORDS = 16;

const { data: DATA, access: ACCESS, processes: PROCESSES } = KINDS.destructive;
const CHANGES_ACCESS = new Set(["chmod", "chown", "tee"]);

const explain = (words: string[]): Explanation =>
  CHANGES_ACCESS.has(toolName(words[0] ?? "")) ? ACCESS : DATA;

interface Found {
  severity: Severity;
  explanation: Explanation;
  // Where the command starts, wrappers included.
  index: number;
}

const destroys = (command: Command, prose: boolean): Found[] => {
  const { words, starts } = command;
  // Prose names the command after other words, as in "then run git reset --hard".
  const later = prose ? words.slice(1) : [];
  return [
    { command, index: command.index },
    ...later.map((_, i) => ({
      command: skipWrappers(words.slice(i + 1, i + 1 + PROSE_WORDS)),
      index: starts[i + 1]!,
    })),
  ].flatMap(({ command: read, index }) => {
    const severity = commandSeverity(read, prose);
    return severity ? [{ severity, index, explanation: explain(read.words) }] : [];
  });
};

const sightings = (file: TextFile): Sighting[] => {
  const { text, statements } = file;
  const startOf = commandStarts(file, leadsCommand);
  const inText = (
    index: number,
    found: string,
    severity: Severity,
    explanation: Explanation,
  ): Sighting => ({
    severity,
    explanation,
    index,
    command: startOf(index),
    quote: { text: found, at: 0 },
  });
  return [
    ...recursiveDeletes(file).map((found) => inText(found.index, found.text, found.severity, DATA)),
    ...Array.from(text.matchAll(FORK_BOMB), (match) =>
      inText(match.index, match[0], "critical", PROCESSES),
    ),
    ...statements.flatMap((statement) =>
      statement.commands
        .flatMap((command) => destroys(command, statement.kind === "prose"))
        .map(({ severity, index, explanation }): Sighting => ({
          severity,
          explanation,
          index,
          command: startOf(index),
          statement,
          quote: { text: statement.text, at: index - statement.index },
        })),
    ),
  ];
};

export const destructive: JudgedRule = { sightings, comments: "lowered", counts: "lines" };
