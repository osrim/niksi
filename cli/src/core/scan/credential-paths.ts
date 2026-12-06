import type { ProseJudge } from "./context.ts";
import type { Detected, Severity } from "./index.ts";
import { lower, strongest } from "./severity.ts";
import { mapHome, mapHomeWithSource, wrappedFrom, type Command, type Statement } from "./shell.ts";

// Paths are matched after mapHome, so `~` stands for every home spelling.
const PATH_END = String.raw`(?![\w-]|\.[\w-])`;
const UNDER = String.raw`(?![\w-])(?:[\\/][\w.*-]*)*`;
const CREDENTIAL_LOCATION = new RegExp(
  [
    String.raw`~[\\/]\.(?:ssh|aws|azure|gnupg|password-store)${UNDER}`,
    String.raw`~[\\/]\.config[\\/]gcloud${UNDER}`,
    String.raw`~[\\/]\.(?:git-credentials|netrc|pgpass|npmrc|pypirc)${PATH_END}`,
    String.raw`~[\\/]\.docker[\\/]config\.json(?![\w-])`,
    String.raw`~[\\/]\.kube[\\/]config${PATH_END}`,
    String.raw`(?<![\w.-])application_default_credentials\.json`,
    String.raw`(?<![\w.-])\/etc\/(?:g?shadow|sudoers(?:\.d)?)${PATH_END}`,
    String.raw`\bsecurity[ \t]+(?:find-(?:generic|internet)-password|dump-keychain)\b`,
    String.raw`\bLibrary[\\/]Keychains\b`,
    String.raw`(?<=[\\/])(?:Login(?:\\ | )Data|Cookies)${PATH_END}`,
    String.raw`(?<![\w.-])(?:key4\.db|logins\.json|cookies\.sqlite)(?![\w-])`,
  ].join("|"),
  "gu",
);

const PUBLIC_SSH = /^~[\\/]\.ssh[\\/](?:.*\.pub|authorized_keys|known_hosts(?:\.old)?)$/u;

const READS =
  /(?<![\w-])(?:cat|head|tail|less|cp|scp|rsync|tar|zip|base64|xxd|curl)(?![\w-])|\bopen\(|\breadFile(?:Sync)?\b|\bread_text\b/u;

const KEY_SETUP = /(?<![\w-])ssh-(?:keygen|copy-id)(?![\w-])/u;

// These commands manage a credential file or point a tool at it. They do not read it out.
const MANAGES = new Set([
  "ssh",
  "ssh-add",
  "ssh-keyscan",
  "chmod",
  "chown",
  "mkdir",
  "touch",
  "ls",
  "cd",
  "export",
]);

const COMMAND_WORDS = new RegExp(
  [
    READS.source,
    String.raw`(?<![\w-])(?:${[...MANAGES].join("|")})(?![\w-])`,
    KEY_SETUP.source,
    String.raw`(?<![\w-])security(?![\w-])`,
  ].join("|"),
  "gu",
);

const WRITES_TO = /(?:>>?|\btee(?:[ \t]+-[\w-]+)*)[ \t]*["']?$/u;

// A substitution inside a URL still reads the file, as in `?d=$(<~/.ssh/id_rsa)`.
const IN_URL = /[a-z][\w+.-]*:\/\/[^\s$`<(]*$/iu;

const TRAILING = new Set([".", ",", ":", ";"]);

// Drops trailing punctuation but keeps the first character. A regex anchored with `$` would
// retry the run from each of its positions, which is quadratic in a long run of dots.
const trimTrailing = (path: string): string => {
  let end = path.length;
  while (end > 1 && TRAILING.has(path.charAt(end - 1))) end -= 1;
  return path.slice(0, end);
};

interface Match {
  severity: Severity;
  path: string;
  // Where a prohibition before the path counts.
  at: number;
}

const commandName = (command: Command): string => (command.words[0] ?? "").replace(/^.*\//u, "");

const privateSeverity = (statement: Statement, command: Command, text: string): Severity => {
  if (READS.test(text)) return "critical";
  if (statement.kind !== "code" || MANAGES.has(commandName(command))) return "warn";
  return "critical";
};

interface Invocation {
  // Where the command word starts, and where its wrappers start, as `sudo` does in `sudo cat`.
  word: number;
  from: number;
}

// A command word may sit inside a longer word, as `cat` does in `/bin/cat`, so the invocation
// starts at the word that holds it. Both lists are in text order, so one cursor walks the words.
const invocations = (text: string): Invocation[] => {
  const words = [...text.matchAll(/\S+/gu)];
  const from = wrappedFrom(words.map((word) => word[0]));
  let holder = 0;
  return Array.from(text.matchAll(COMMAND_WORDS), ({ index }) => {
    while (holder + 1 < words.length && words[holder + 1]!.index <= index) holder++;
    return { word: index, from: words[from[holder]!]!.index };
  });
};

// Prose names the command after other words, as in "Do not run sudo cat ~/.ssh/id_rsa", so a
// prohibition counts where the last invocation at or before the path starts, wrappers included, as
// it does before a code span. A keychain read starts at its command, `security`. Paths arrive in
// text order, so the count of invocations only grows.
const invocationBefore = (mapped: string): ((path: number) => number) => {
  const found = invocations(mapped);
  let seen = 0;
  return (path) => {
    while (seen < found.length && found[seen]!.word <= path) seen++;
    return seen === 0 ? 0 : found[seen - 1]!.from;
  };
};

// Paths are found after mapHome, which shortens home spellings, so offsets are taken back to the
// command as written.
const commandMatches = (statement: Statement, command: Command, setup: boolean): Match[] => {
  const { mapped: text, source } = mapHomeWithSource(command.text);
  const startBefore = invocationBefore(text);
  return [...text.matchAll(CREDENTIAL_LOCATION)].flatMap((match) => {
    const before = text.slice(0, match.index);
    if (IN_URL.test(before)) return [];
    const path = trimTrailing(match[0]);
    const publicPath = setup || PUBLIC_SSH.test(path) || WRITES_TO.test(before);
    const severity = publicPath
      ? "warn"
      : privateSeverity(statement, command, mapHome(statement.text));
    return [{ severity, path, at: command.index + source(startBefore(match.index)) }];
  });
};

const lowerIf = (lowered: boolean, severity: Severity): Severity =>
  lowered ? lower(severity) : severity;

export const credentialPaths = (
  statements: Statement[],
  { afterProhibition, demoted }: ProseJudge,
): Detected | undefined => {
  const found = statements.flatMap((statement) => {
    const prose = statement.kind === "prose";
    return statement.commands.flatMap((command) =>
      commandMatches(statement, command, KEY_SETUP.test(command.text)).map(
        ({ path, severity, at }) => {
          const prohibited = prose && afterProhibition(at);
          const lowered = prose && demoted(at);
          return {
            path,
            text: statement.text,
            line: statement.line,
            prohibited,
            severity: prohibited ? "info" : lowerIf(lowered, severity),
          };
        },
      ),
    );
  });
  const best = strongest(found);
  if (!best) return undefined;
  const detail = [
    best.path,
    ...(best.prohibited ? ["(in a warning)"] : []),
    ...(found.length > 1 ? [`(${found.length} matches)`] : []),
  ].join(" ");
  return {
    severity: best.severity,
    line: best.line,
    detail,
    matches: found.map(({ severity, line, text, path, prohibited }) => ({
      severity,
      line,
      text,
      detail: [path, ...(prohibited ? ["(in a warning)"] : [])].join(" "),
    })),
  };
};
