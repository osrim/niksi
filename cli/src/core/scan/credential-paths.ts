import type { ProseJudge } from "./context.ts";
import type { Detected, Severity } from "./index.ts";
import { lowerIf, strongest } from "./severity.ts";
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

const BLANK = /[ \t]/u;
const OPTION_CHAR = /[\w-]/u;
const WORD_CHAR = /\w/u;

// Where the `tee` option that ends at `end` starts, past the blanks before it, or -1.
const optionBefore = (text: string, end: number): number => {
  let start = end;
  while (start > 0 && OPTION_CHAR.test(text.charAt(start - 1))) start -= 1;
  if (end - start < 2 || text.charAt(start) !== "-" || !BLANK.test(text.charAt(start - 1))) {
    return -1;
  }
  while (start > 0 && BLANK.test(text.charAt(start - 1))) start -= 1;
  return start;
};

// Whether the text before `end` redirects into the path, as `> ~/.ssh/config` and
// `tee -a ~/.ssh/config` do. Read backward from `end`, so a long line is not rescanned per path.
const writesTo = (text: string, end: number): boolean => {
  let at = end;
  if (at > 0 && "\"'".includes(text.charAt(at - 1))) at -= 1;
  while (at > 0 && BLANK.test(text.charAt(at - 1))) at -= 1;
  if (text.charAt(at - 1) === ">") return true;
  while (at >= 3) {
    if (text.slice(at - 3, at) === "tee" && !WORD_CHAR.test(text.charAt(at - 4))) return true;
    at = optionBefore(text, at);
  }
  return false;
};

const URL_DELIMITER = /[\s$`<(]/u;
const SCHEME_CHAR = /[\w+.-]/iu;
const SCHEME_START = /[a-z]/iu;

const hasScheme = (text: string, colon: number): boolean => {
  for (let at = colon - 1; at >= 0 && SCHEME_CHAR.test(text.charAt(at)); at -= 1) {
    if (SCHEME_START.test(text.charAt(at))) return true;
  }
  return false;
};

// The spans that a URL covers past its `://`, each up to the next character that ends a URL. A
// substitution inside a URL still reads the file, as in `?d=$(<~/.ssh/id_rsa)`.
const urlSpans = (text: string): { from: number; to: number }[] => {
  const spans: { from: number; to: number }[] = [];
  let reached = 0;
  for (let colon = text.indexOf("://"); colon >= 0; colon = text.indexOf("://", colon + 1)) {
    if (!hasScheme(text, colon)) continue;
    const from = colon + 3;
    let to = Math.max(from, reached);
    while (to < text.length && !URL_DELIMITER.test(text.charAt(to))) to += 1;
    reached = to;
    spans.push({ from, to });
  }
  return spans;
};

// Whether a URL runs up to each offset. Offsets arrive in text order and both ends of the spans
// only grow, so one cursor walks the spans.
const inUrl = (text: string): ((index: number) => boolean) => {
  const spans = urlSpans(text);
  let next = 0;
  return (index) => {
    while (next < spans.length && spans[next]!.to < index) next += 1;
    return next < spans.length && spans[next]!.from <= index;
  };
};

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

const privateSeverity = (
  statement: Statement,
  command: Command,
  reads: () => boolean,
): Severity => {
  if (reads()) return "critical";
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
const commandMatches = (
  statement: Statement,
  command: Command,
  statementReads: () => boolean,
): Match[] => {
  const setup = KEY_SETUP.test(command.text);
  const { mapped: text, source } = mapHomeWithSource(command.text);
  const startBefore = invocationBefore(text);
  const urlAt = inUrl(text);
  let readOut: Severity | undefined;
  return [...text.matchAll(CREDENTIAL_LOCATION)].flatMap((match) => {
    if (urlAt(match.index)) return [];
    const path = trimTrailing(match[0]);
    const publicPath = setup || PUBLIC_SSH.test(path) || writesTo(text, match.index);
    const severity = publicPath
      ? "warn"
      : (readOut ??= privateSeverity(statement, command, statementReads));
    return [{ severity, path, at: command.index + source(startBefore(match.index)) }];
  });
};

export const credentialPaths = (
  statements: Statement[],
  { afterProhibition, demoted }: ProseJudge,
): Detected | undefined => {
  const found = statements.flatMap((statement) => {
    const prose = statement.kind === "prose";
    let reads: boolean | undefined;
    // Any read word in the statement counts, as in `cat ~/.ssh/id_rsa | nc`, so test it once.
    const statementReads = (): boolean => (reads ??= READS.test(mapHome(statement.text)));
    return statement.commands.flatMap((command) =>
      commandMatches(statement, command, statementReads).map(({ path, severity, at }) => {
        const prohibited = prose && afterProhibition(at);
        const lowered = prose && demoted(at);
        return {
          path,
          text: statement.text,
          line: statement.line,
          prohibited,
          severity: prohibited ? "info" : lowerIf(lowered, severity),
        };
      }),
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
