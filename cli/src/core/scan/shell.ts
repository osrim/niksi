import type { MarkdownMap, Span } from "../skill/markdown.ts";

export const HOME = "~";

const HOME_SPELLING =
  /\$\{HOME\}|\$HOME(?!\w)|%USERPROFILE%|\$env:(?:USERPROFILE|HOME)(?!\w)|(?<![\w.~/\\-])(?:[A-Za-z]:\\Users|\/Users|\/home)[\\/][^\\/\s"'`;|&<>()]+/giu;

export const mapHome = (text: string): string => text.replaceAll(HOME_SPELLING, HOME);

// mapHome, and `source`, which takes an offset in the mapped text back to the same place in `text`.
export const mapHomeWithSource = (
  text: string,
): { mapped: string; source: (index: number) => number } => {
  // From mapped offset `froms[k]` on, the text as written runs `shifts[k]` characters further.
  const froms: number[] = [];
  const shifts: number[] = [];
  let shrunk = 0;
  for (const match of text.matchAll(HOME_SPELLING)) {
    froms.push(match.index - shrunk + HOME.length);
    shrunk += match[0].length - HOME.length;
    shifts.push(shrunk);
  }
  const source = (index: number): number =>
    index + (shifts[lastAtOrBefore(froms, index, (from) => from)] ?? 0);
  return { mapped: text.replaceAll(HOME_SPELLING, HOME), source };
};

// Code is a script line or a code block line, prose is other Markdown text and inline code.
export type StatementKind = "code" | "comment" | "prose";

export interface Substitution {
  kind: "$(" | "<(";
  // Offset of the body in the scanned text, as exact as the command's `index`.
  index: number;
  body: string;
}

export interface Command {
  // Offset of the command in the scanned text. Exact for prose, the first line for code.
  index: number;
  text: string;
  // Unquoted, with wrappers and leading assignments skipped and home spellings mapped.
  words: string[];
  // Offset of each word in the scanned text, as exact as `index`.
  starts: number[];
  // The skipped wrappers, such as `sudo` and `nohup`.
  wrappers: string[];
  // The shell syntax skipped before it, as written, such as `then `, `(`, or `case x in x) `.
  lead: string;
  substitutions: Substitution[];
}

export interface Statement {
  kind: StatementKind;
  line: number;
  // Offset of the statement in the scanned text. Exact for prose, the first line for code.
  index: number;
  text: string;
  commands: Command[];
  // Ended by a single `&`.
  background: boolean;
}

// The index of the last item that starts at or before `index`, or -1. Items are in text order.
export const lastAtOrBefore = <T>(
  items: readonly T[],
  index: number,
  startOf: (item: T) => number,
): number => {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (startOf(items[middle]!) <= index) low = middle + 1;
    else high = middle;
  }
  return low - 1;
};

export const statementAt = (
  statements: readonly Statement[],
  index: number,
): Statement | undefined => statements[lastAtOrBefore(statements, index, (each) => each.index)];

const WRAPPERS = new Map<string, Set<string>>([
  ["sudo", new Set(["-u", "-g", "-C", "-D", "-h", "-p", "-R", "-r", "-T", "-t", "-U"])],
  ["doas", new Set(["-u", "-C"])],
  ["env", new Set(["-u", "-C"])],
  ["nohup", new Set()],
  ["setsid", new Set()],
  ["time", new Set(["-f", "-o"])],
  ["xargs", new Set(["-a", "-d", "-E", "-I", "-L", "-n", "-P", "-s"])],
]);

// Shell builtins that run the command after them. In a sentence they are ordinary words.
const BUILTIN_WRAPPERS = new Map<string, Set<string>>([
  ["builtin", new Set()],
  ["command", new Set()],
  ["exec", new Set(["-a"])],
]);
const SHELL_WRAPPERS = new Map([...WRAPPERS, ...BUILTIN_WRAPPERS]);

export const isBuiltinWrapper = (word: string): boolean => BUILTIN_WRAPPERS.has(word);

const ASSIGNMENT = /^[A-Za-z_]\w*=/u;
// `command -v curl` only looks the command up.
const LOOKS_UP = /^-p*[vV]/u;

// The index past the wrappers and assignments that start at `start`, collected into `wrappers`.
const wrappersEnd = (
  words: string[],
  start: number,
  wrappers: string[] = [],
  known = WRAPPERS,
): number => {
  let i = start;
  while (i < words.length) {
    const word = words[i]!;
    if (ASSIGNMENT.test(word)) {
      i++;
      continue;
    }
    const takesValue = known.get(word);
    if (!takesValue) break;
    let next = i + 1;
    while (words[next]?.startsWith("-")) next += takesValue.has(words[next]!) ? 2 : 1;
    const options = word === "command" ? words.slice(i + 1, next) : [];
    if (options.some((option) => LOOKS_UP.test(option))) break;
    wrappers.push(word);
    i = next;
  }
  return Math.min(i, words.length);
};

export const skipWrappers = (words: string[]): Pick<Command, "words" | "wrappers"> => {
  const wrappers: string[] = [];
  return { words: words.slice(wrappersEnd(words, 0, wrappers)), wrappers };
};

// For each word, the index of the first wrapper or assignment directly before it, as `sudo` is for
// `cat` in `sudo -u root cat`. A word with none before it maps to itself.
export const wrappedFrom = (words: string[]): number[] => {
  const from = words.map((_, i) => i);
  for (let i = 0; i < words.length;) {
    const end = wrappersEnd(words, i);
    if (end > i && end < words.length) from[end] = i;
    i = Math.max(end, i + 1);
  }
  return from;
};

interface Frame {
  close: string;
  start: number;
  kind?: Substitution["kind"];
}

// An unquoted `(` or `)` outside a substitution.
interface Bracket {
  opens: boolean;
  // Offsets in the word and in the scanned text.
  at: number;
  index: number;
  // The bracket that closes or opens the pair.
  mate?: Bracket;
  // A `(` opens a subshell, and a `)` ends the pattern of a `case` arm.
  // "text" is a `(` that is no shell syntax, as in `(x) => y` and `name(x)`.
  role?: "subshell" | "pattern" | "text";
}

// A word, or a piece of one around an unquoted bracket: `x)curl` is `x`, `)`, and `curl`.
interface Token {
  text: string;
  index: number;
  quoted: boolean;
  // The number of the word that holds it.
  word: number;
  bracket?: Bracket;
}

interface Word extends Token {
  brackets?: Bracket[];
}

interface SplitCommand {
  start: number;
  end: number;
  words: Word[];
  substitutions: Substitution[];
}

interface Draft {
  start: number;
  end: number;
  commands: SplitCommand[];
  background: boolean;
}

type FdPrefix = "digits" | "ampersand" | "arrows" | "none";

const nextFd = (fd: FdPrefix, ch: string): FdPrefix => {
  if (ch === ">") return fd === "none" ? "none" : "arrows";
  if (fd !== "digits") return "none";
  if (ch === "&") return "ampersand";
  return ch >= "0" && ch <= "9" ? "digits" : "none";
};

interface Splitter {
  text: string;
  shell: boolean;
  // Where this statement run starts in `text`, and where reading resumes.
  from: number;
  at: number;
  drafts: Draft[];
  stack: Frame[];
  commands: SplitCommand[];
  words: Word[];
  substitutions: Substitution[];
  word: Word | undefined;
  // How far the word reads as a file descriptor and redirect, such as `2>` or `&>>`.
  fd: FdPrefix;
  statementStart: number;
  commandStart: number;
}

const OPENERS: Record<string, Substitution["kind"] | undefined> = { "$(": "$(", "<(": "<(" };

// A Windows path such as C:\Users\ada keeps its backslashes: only these characters are escaped.
const ESCAPABLE = /[\s"'`$\\|&;<>()#*?[\]{}!~]/u;

const touch = (s: Splitter, i: number): void => {
  if (s.statementStart < 0) s.statementStart = i;
  if (s.commandStart < 0) s.commandStart = i;
  if (s.word === undefined) {
    s.word = { text: "", index: i, quoted: false, word: s.words.length };
    s.fd = "digits";
  }
};

const append = (s: Splitter, chars: string, i: number): void => {
  touch(s, i);
  s.word!.text += chars;
  for (const ch of chars) s.fd = nextFd(s.fd, ch);
};

// An unquoted `>` starts a redirect, so `url>file` is the word `url` and `>file`. A file
// descriptor such as the `2` in `2>err` stays with it.
const appendUnquoted = (s: Splitter, ch: string, i: number): void => {
  if (ch === ">" && s.word !== undefined && s.fd === "none") endWord(s);
  append(s, ch, i);
  if (ch !== "(" && ch !== ")") return;
  (s.word!.brackets ??= []).push({ opens: ch === "(", at: s.word!.text.length - 1, index: i });
};

const endWord = (s: Splitter): void => {
  if (s.word !== undefined) s.words.push(s.word);
  s.word = undefined;
};

const endCommand = (s: Splitter, end: number): void => {
  endWord(s);
  if (s.commandStart >= 0) {
    const { commandStart: start, words, substitutions } = s;
    s.commands.push({ start, end, words, substitutions });
  }
  s.words = [];
  s.substitutions = [];
  s.commandStart = -1;
};

const endStatement = (s: Splitter, end: number, background = false): void => {
  endCommand(s, end);
  if (s.commands.length > 0) {
    s.drafts.push({ start: s.statementStart, end, commands: s.commands, background });
  }
  s.commands = [];
  s.statementStart = -1;
};

const quote = (s: Splitter, i: number): void => {
  touch(s, i);
  s.word!.quoted = true;
};

// A quote that opens or closes at the top level is dropped from the word.
const open = (s: Splitter, frame: Frame, chars: string, i: number): void => {
  if (s.stack.length === 0 && !frame.kind) quote(s, i);
  else append(s, chars, i);
  s.stack.push(frame);
};

const close = (s: Splitter, chars: string, i: number): void => {
  const frame = s.stack.pop()!;
  if (s.stack.length === 0 && !frame.kind) quote(s, i);
  else append(s, chars, i);
  if (frame.kind && !s.stack.some((outer) => outer.kind)) {
    s.substitutions.push({
      kind: frame.kind,
      index: frame.start,
      body: s.text.slice(frame.start, i),
    });
  }
};

// Returns the last index it consumed, or undefined when `ch` opens nothing.
const opening = (s: Splitter, ch: string, i: number, inDouble: boolean): number | undefined => {
  const pair = s.text.slice(i, i + 2);
  const kind = OPENERS[pair];
  if (kind && !(inDouble && kind === "<(")) {
    open(s, { close: ")", start: i + 2, kind }, pair, i);
    return i + 1;
  }
  if (pair === ">(" && !inDouble) {
    open(s, { close: ")", start: i + 2 }, pair, i);
    return i + 1;
  }
  if (!s.shell) return undefined;
  if (ch === "`") {
    open(s, { close: "`", start: i + 1, kind: "$(" }, ch, i);
    return i;
  }
  if ((ch === "'" || ch === '"') && !inDouble) {
    open(s, { close: ch, start: i + 1 }, ch, i);
    return i;
  }
  return undefined;
};

const nested = (s: Splitter, ch: string, i: number): number => {
  const top = s.stack.at(-1)!;
  if (top.close === "'" && ch !== "'") append(s, ch, i);
  else if (ch === top.close) close(s, ch, i);
  else if (ch === "(" && top.close === ")") open(s, { close: ")", start: i + 1 }, ch, i);
  else return opening(s, ch, i, top.close === '"') ?? (append(s, ch, i), i);
  return i;
};

const endsStatement = (s: Splitter, i: number): boolean => {
  const next = s.text[i + 1];
  const previous = i > s.from ? s.text[i - 1]! : "";
  if (/[<>]/u.test(previous)) return false;
  return next === undefined || /\s/u.test(next) || (s.shell && next === ")");
};

const topLevel = (s: Splitter, ch: string, i: number): number | "comment" => {
  const next = s.text[i + 1];
  if (/\s/u.test(ch)) endWord(s);
  else if (s.shell && ch === "#" && s.word === undefined) return "comment";
  else if (ch === ";") endStatement(s, i);
  else if (ch === "&" && next !== "&" && endsStatement(s, i)) endStatement(s, i, true);
  else if ((ch === "&" || ch === "|") && next === ch) {
    endStatement(s, i);
    return i + 1;
  } else if (ch === "|" && s.fd === "arrows" && s.word?.text.endsWith(">")) {
    append(s, ch, i);
  } else if (ch === "|") {
    endCommand(s, i);
    return next === "&" ? i + 1 : i;
  } else return opening(s, ch, i, false) ?? (appendUnquoted(s, ch, i), i);
  return i;
};

const escape = (s: Splitter, i: number): number | undefined => {
  const next = s.text[i + 1];
  if (!s.shell || s.text[i] !== "\\" || s.stack.at(-1)?.close === "'") return undefined;
  if (next === undefined || !ESCAPABLE.test(next)) return undefined;
  append(s, s.stack.length === 0 ? next : `\\${next}`, i);
  s.word!.quoted = true;
  return i + 1;
};

const splitter = (text: string, shell: boolean): Splitter => ({
  text,
  shell,
  from: 0,
  at: 0,
  drafts: [],
  stack: [],
  commands: [],
  words: [],
  substitutions: [],
  word: undefined,
  fd: "digits",
  statementStart: -1,
  commandStart: -1,
});

// Reads on from where the last call stopped, up to `to`. Returns where a comment starts, if one does.
const scan = (s: Splitter, to: number): number | undefined => {
  let i = s.at;
  for (; i < to; i++) {
    const escaped = escape(s, i);
    if (escaped !== undefined) {
      i = escaped;
      continue;
    }
    const ch = s.text[i]!;
    const consumed = s.stack.length > 0 ? nested(s, ch, i) : topLevel(s, ch, i);
    if (consumed === "comment") {
      s.at = i + 1;
      return i;
    }
    i = consumed;
  }
  s.at = i;
  return undefined;
};

// Splits one logical line into statements. Shell text honors quotes, escapes, backticks and `#`.
const split = (text: string, shell: boolean): { drafts: Draft[]; commentAt?: number } => {
  const s = splitter(text, shell);
  const comment = scan(s, text.length);
  endStatement(s, comment ?? text.length);
  return comment === undefined
    ? { drafts: s.drafts }
    : { drafts: s.drafts, commentAt: comment + 1 };
};

interface Segment {
  text: string;
  line: number;
  index: number;
}

// A statement as the splitter found it, before its shell syntax is read.
interface RawStatement {
  kind: StatementKind;
  // In a sentence and in a comment, brackets and keywords are only text.
  syntax: boolean;
  segment: Segment;
  start: number;
  end: number;
  commands: RawCommand[];
  background: boolean;
}

interface RawCommand {
  tokens: Token[];
  end: number;
  substitutions: Substitution[];
}

const wordTokens = (whole: Word): Token | Token[] => {
  const { text, quoted, word, brackets } = whole;
  if (!brackets) return whole;
  const tokens: Token[] = [];
  let from = 0;
  let { index } = whole;
  for (const bracket of brackets) {
    if (bracket.at > from) tokens.push({ text: text.slice(from, bracket.at), index, quoted, word });
    tokens.push({ text: text[bracket.at]!, index: bracket.index, quoted: false, word, bracket });
    from = bracket.at + 1;
    index = bracket.index + 1;
  }
  if (from < text.length) tokens.push({ text: text.slice(from), index, quoted, word });
  return tokens;
};

const LOOPS = ["for", "while", "until", "select"];
// The reserved word that a compound command needs later, and the ones that a part of one needs
// earlier. Without them `if (x) {` and `else x = 1` are another language.
const NEEDS_LATER = new Map([
  ["if", "then"],
  ["elif", "then"],
  ["while", "do"],
  ["until", "do"],
]);
const NEEDS_EARLIER = new Map([
  ["then", ["if", "elif"]],
  ["else", ["then"]],
  ["do", LOOPS],
]);
const COMPOUND_WORDS = new Set([...LOOPS, "if", "elif", "then", "do", "case", "esac"]);
const COMPOUND_ENDS = new Set(["fi", "done", "esac", "}"]);
// What can follow the end of a compound command, as `then` does in `(true) then`.
const CONTINUES = new Set([...COMPOUND_ENDS, "then", "do", "else", "elif"]);
const OPENS_BODY = new Set([...LOOPS, "(", "{", "[[", "if", "case"]);
const LEADS = new Set([...LOOPS, ..."{ ! if then elif else do time coproc".split(" ")]);
const STARTS_REDIRECT = /^(?:\d*[<>]|&>)/u;
// A key or an operator of another language, as in `{ git: 1 }` and `{ git = 1 }`.
const KEY = /[,:]$/u;
// Python and TypeScript join names with these, as in `(git is None)`.
const OPERATOR_WORDS = new Set("is in not and or for if else as satisfies instanceof".split(" "));
const COMPARES_OR_SETS = /^(?:=|[=!]==?|[-+*/%|&?]{1,2}=)$/u;
const OPERATOR = /^(?:[=:,?+*%^!]+|[-+*/%|&?<>!=:]{1,3}=|=>)$/u;
const NAME = /^[A-Za-z_]\w*$/u;

const isReserved = ({ text, quoted }: Token, words: Set<string>): boolean =>
  !quoted && words.has(text);

const isOpening = (token: Token | undefined): boolean => token?.bracket?.opens === true;

const isClosing = (token: Token | undefined): boolean => token?.bracket?.opens === false;

// The first and the last statement that holds each word of a compound command.
interface Compounds {
  first: Map<string, number>;
  last: Map<string, number>;
}

const readCompounds = (statements: readonly RawStatement[]): Compounds => {
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  for (const [n, { commands }] of statements.entries()) {
    for (const [c, { tokens }] of commands.entries()) {
      for (const [t, token] of tokens.entries()) {
        if (!isReserved(token, COMPOUND_WORDS)) continue;
        const { text } = token;
        // `then = x` assigns to a variable of another language.
        if (COMPARES_OR_SETS.test(tokens[t + 1]?.text ?? "")) continue;
        if (text === "then" || text === "do") {
          const before = tokens[t - 1];
          const ends =
            before && (isReserved(before, COMPOUND_ENDS) || /^(?:\)|\]\])$/u.test(before.text));
          if (before ? !ends : c > 0) continue;
        }
        if (!first.has(text)) first.set(text, n);
        last.set(text, n);
      }
    }
  }
  return { first, last };
};

const inCompound = ({ first, last }: Compounds, word: string, n: number): boolean => {
  const later = NEEDS_LATER.get(word);
  if (later !== undefined) return (last.get(later) ?? -1) >= n;
  const earlier = NEEDS_EARLIER.get(word);
  return !earlier || earlier.some((each) => (first.get(each) ?? Infinity) <= n);
};

const inCase = ({ first, last }: Compounds, n: number): boolean =>
  (first.get("case") ?? Infinity) <= n && (last.get("esac") ?? -1) >= n;

const canFollowSubshell = (token: Token | undefined): boolean =>
  token === undefined ||
  isClosing(token) ||
  STARTS_REDIRECT.test(token.text) ||
  isReserved(token, CONTINUES);

// Whether a command can start at `t`, as far as the token before it tells.
const startsCommand = (tokens: readonly Token[], t: number): boolean => {
  const before = tokens[t - 1];
  return !before || before.bracket !== undefined || isReserved(before, LEADS);
};

// Whether a word that starts at `t` can be the pattern of a `case` arm.
const startsPattern = (tokens: readonly Token[], t: number): boolean =>
  startsCommand(tokens, t) || tokens[t - 1]!.text === "in";

interface Pending {
  bracket: Bracket;
  tokens: readonly Token[];
  t: number;
  // The number of its statement.
  n: number;
}

// Pairs the brackets of a run of code, and finds the ones that end the pattern of a `case` arm.
const pairBrackets = (statements: readonly RawStatement[], compounds: Compounds): void => {
  const pending: Pending[] = [];
  const pair = (
    bracket: Bracket,
    { tokens, t, n }: Omit<Pending, "bracket">,
    pattern: number,
  ): void => {
    const ends = canFollowSubshell(tokens[t + 1]);
    const top = pending.at(-1);
    const inWord = top?.n === n && top.bracket.role === "text";
    if (!ends && !inWord && inCase(compounds, n) && startsPattern(tokens, pattern)) {
      bracket.role = "pattern";
      // `(x)` is a pattern too, but the `(` in `(case y in x)` opens a subshell.
      if (top?.tokens !== tokens || t - top.t > 2) return;
    }
    if (!top) return;
    pending.pop();
    top.bracket.mate = bracket;
    bracket.mate = top.bracket;
    if (!ends) top.bracket.role = "text";
  };
  for (const [n, { commands }] of statements.entries()) {
    for (const { tokens } of commands) {
      // Where the word that ends before the current token starts.
      let ended = 0;
      let start = 0;
      for (const [t, { bracket, word }] of tokens.entries()) {
        if (word !== tokens[t - 1]?.word) [ended, start] = [start, t];
        if (bracket?.opens) {
          if (!startsPattern(tokens, t)) bracket.role = "text";
          pending.push({ bracket, tokens, t, n });
        } else if (bracket) pair(bracket, { tokens, t, n }, t === start ? ended : start);
      }
    }
  }
};

// Where each command after the first one in `tokens` starts: after the pattern of a `case` arm,
// and at a reserved word that follows the end of a compound command.
const innerStarts = (tokens: readonly Token[], n: number, compounds: Compounds): number[] => {
  const starts: number[] = [];
  if (compounds.last.size === 0) return starts;
  let ended = false;
  let tests = false;
  for (const [t, token] of tokens.entries()) {
    const afterPattern = tokens[t - 1]?.bracket?.role === "pattern" && !isClosing(token);
    const continues = ended && isReserved(token, CONTINUES) && inCompound(compounds, token.text, n);
    if (afterPattern || continues) starts.push(t);
    tests ||= token.text === "[[" && startsCommand(tokens, t);
    ended =
      (isClosing(token) &&
        token.bracket!.mate !== undefined &&
        token.bracket!.mate.role !== "text") ||
      (tests && token.text === "]]") ||
      ((t === 0 || ended) && isReserved(token, COMPOUND_ENDS));
  }
  return starts;
};

// The index of the function body after `f()`, `function f`, or `function f()`, or `at` without one.
const functionBody = (tokens: readonly Token[], at: number): number => {
  const named = tokens[at]!.text === "function";
  const name = named ? at + 1 : at;
  const brackets = isOpening(tokens[name + 1]) && isClosing(tokens[name + 2]);
  const body = tokens[brackets ? name + 3 : name + 1];
  if (!(named || brackets) || !body || !isReserved(body, OPENS_BODY)) return at;
  return brackets ? name + 3 : name + 1;
};

interface Lead {
  // The number of tokens before the command.
  length: number;
  subshells: Bracket[];
  braced: boolean;
}

const NO_LEAD: Lead = { length: 0, subshells: [], braced: false };

// `(…)` and `{…}` also write an expression, a tuple, or an object in other languages. A name on its
// own is one, unless a pipe feeds it, as in `curl … | (sh)`.
const isCommandLike = (
  tokens: readonly Token[],
  { length, subshells, braced }: Lead,
  piped: boolean,
): boolean => {
  const name = tokens[length]!;
  const next = tokens[length + 1];
  if (KEY.test(name.text) || (next && !next.quoted && OPERATOR.test(next.text))) return false;
  const last = tokens.findLastIndex((token) => !isClosing(token) && token.text !== "}");
  if (last === length && !piped && NAME.test(name.text)) return false;
  if (next && isReserved(next, OPERATOR_WORDS)) {
    const closing = tokens.slice(last + 1);
    const mate = subshells.at(-1)?.mate;
    if (closing.some(({ bracket }) => (bracket ? bracket === mate : braced))) return false;
  }
  return !braced || !tokens.some(({ text, quoted }) => !quoted && /^\}./u.test(text));
};

// How many tokens the keyword at `at` takes, or 0 when it is an ordinary word there.
const keywordLength = (tokens: readonly Token[], at: number): number => {
  const { text } = tokens[at]!;
  if (text === "for" || text === "select") return tokens[at + 2]?.text === "do" ? 2 : 0;
  if (text !== "time") return 1;
  const length = tokens[at + 1]?.text === "-p" ? 2 : 1;
  const next = tokens[at + length];
  return next && (isOpening(next) || isReserved(next, LEADS)) ? length : 0;
};

// The keywords and brackets before the first command of `tokens`.
const readLead = (
  tokens: readonly Token[],
  n: number,
  compounds: Compounds,
  piped: boolean,
): Lead => {
  const lead: Lead = { length: 0, subshells: [], braced: false };
  let compound = false;
  for (let t = 0; t < tokens.length; lead.length = t) {
    const { text, bracket } = tokens[t]!;
    const body = bracket ? t : functionBody(tokens, t);
    if (bracket) {
      if (!bracket.opens) break;
      if (bracket.role === "text") return NO_LEAD;
      lead.subshells.push(bracket);
      t++;
    } else if (body > t) t = body;
    else {
      const length = isReserved(tokens[t]!, LEADS) ? keywordLength(tokens, t) : 0;
      if (length === 0) break;
      if (!inCompound(compounds, text, n)) return NO_LEAD;
      compound ||= NEEDS_LATER.has(text) || NEEDS_EARLIER.has(text);
      lead.braced ||= text === "{";
      t += length;
    }
  }
  // A line that holds only a lead, such as `then`, leaves the command to the next line.
  const empty = lead.length === tokens.length;
  const reads = empty || (compound && !lead.braced) || isCommandLike(tokens, lead, piped);
  const own = reads ? undefined : new Set(tokens.map(({ bracket }) => bracket));
  for (const bracket of lead.subshells) {
    // A subshell that goes on after an unread command still holds the ones after it.
    if (!own || !bracket.mate || !own.has(bracket.mate)) bracket.role = "subshell";
  }
  return reads && !empty ? lead : NO_LEAD;
};

// A command past its lead, without the brackets that close its subshells.
interface Read {
  start: number;
  end: number;
  command: Command;
  lead: Lead;
  // The brackets left out, and the last of them, which end the command.
  dropped: Token[];
  closing: Token[];
}

const readCommand = (
  { kind, segment, syntax }: RawStatement,
  { tokens, end, substitutions }: RawCommand,
  { lead, from, braced }: { lead: Lead; from: number; braced: boolean },
): Read | undefined => {
  const drops = ({ text, quoted, bracket }: Token): boolean =>
    bracket
      ? !bracket.opens && bracket.mate?.role === "subshell"
      : braced && !quoted && text === "}";
  const kept: { text: string; index: number }[] = [];
  const dropped: Token[] = [];
  let closing: Token[] = [];
  let word = -1;
  for (let t = lead.length; t < tokens.length; t++) {
    const token = tokens[t]!;
    if (syntax && drops(token)) {
      dropped.push(token);
      closing.push(token);
      word = -1;
      continue;
    }
    const joined = token.word === word ? kept.pop() : undefined;
    kept.push(joined ? { text: joined.text + token.text, index: joined.index } : token);
    word = token.word;
    if (closing.length > 0) closing = [];
  }
  if (kept.length === 0) return undefined;
  // In a code span the command keeps its lead, so a prohibition directly before the span governs it.
  const start = tokens[kind === "code" ? lead.length : 0]!.index;
  const words = kept.map(({ text }) => text);
  const wrappers: string[] = [];
  const skipped = wrappersEnd(words, 0, wrappers, syntax ? SHELL_WRAPPERS : WRAPPERS);
  const command = {
    index: segment.index + start,
    text: segment.text.slice(start, closing[0]?.index ?? end).trim(),
    words: words.slice(skipped).map(mapHome),
    starts: kept.slice(skipped).map(({ index }) => segment.index + index),
    wrappers,
    lead: segment.text.slice(from, start),
    substitutions: substitutions.map((sub) => ({ ...sub, index: segment.index + sub.index })),
  };
  return { start, end, command, lead, dropped, closing };
};

// A statement leaves out the brackets around the whole of it, and keeps both brackets of a
// subshell that ends before it does, as in `(curl …) | sh`.
const spanOf = (reads: readonly Read[]): { start: number; end: number } => {
  const [first] = reads as [Read];
  const last = reads.at(-1)!;
  if (first.lead.length === 0 && last.closing.length === 0)
    return { start: first.start, end: last.end };
  const inner = new Set(reads.slice(1).flatMap(({ lead }) => lead.subshells));
  const outer = last.closing.filter(({ bracket }) => !bracket || !inner.has(bracket.mate!));
  const around = new Set(outer.map(({ bracket }) => bracket));
  const inside = new Set(reads.flatMap(({ dropped }) => dropped.map(({ bracket }) => bracket)));
  const kept = first.lead.subshells.find(
    ({ mate }) => mate && inside.has(mate) && !around.has(mate),
  );
  return { start: kept?.index ?? first.start, end: outer[0]?.index ?? last.end };
};

const statementOf = (
  { kind, segment }: RawStatement,
  reads: readonly Read[],
  { start, end }: { start: number; end: number },
  background: boolean,
): Statement => ({
  kind,
  line: segment.line,
  index: segment.index + start,
  text: segment.text.slice(start, end).trim(),
  commands: reads.map(({ command }) => command),
  background,
});

// The command that starts at each of `starts`, with its share of the substitutions.
const cutCommand = (command: RawCommand, starts: number[]): RawCommand[] => {
  if (starts.length === 0) return [command];
  const { tokens, end, substitutions } = command;
  let sub = 0;
  return [0, ...starts].map((from, i) => {
    const to = starts[i];
    const until = to === undefined ? end : tokens[to]!.index;
    const first = sub;
    while (sub < substitutions.length && substitutions[sub]!.index < until) sub++;
    return {
      tokens: tokens.slice(from, to),
      end: until,
      substitutions: substitutions.slice(first, sub),
    };
  });
};

const readStatement = (raw: RawStatement, n: number, compounds: Compounds): Statement[] => {
  const statements: Statement[] = [];
  let reads: Read[] = [];
  let braced = false;
  // Where the statement being read starts, and the one before it on the same line.
  let opened = raw.start;
  let before = raw.start;
  for (const command of raw.commands) {
    for (const [i, part] of cutCommand(
      command,
      innerStarts(command.tokens, n, compounds),
    ).entries()) {
      if (i > 0 && raw.kind === "code") {
        if (reads.length > 0) statements.push(statementOf(raw, reads, spanOf(reads), false));
        reads = [];
        braced = false;
        before = opened;
        opened = part.tokens[0]!.index;
      }
      const lead = readLead(part.tokens, n, compounds, raw.commands.length > 1);
      braced ||= lead.braced;
      const from = reads.length === 0 ? before : part.tokens[0]!.index;
      const read = readCommand(raw, part, { lead, from, braced });
      if (read) reads.push(read);
    }
  }
  if (reads.length === 0) return statements;
  const span = raw.kind === "code" ? spanOf(reads) : raw;
  return [...statements, statementOf(raw, reads, span, raw.background)];
};

const plainStatement = (raw: RawStatement): Statement => {
  const reads = raw.commands.map((command) => {
    const from = command.tokens[0]!.index;
    return readCommand(raw, command, { lead: NO_LEAD, from, braced: false })!;
  });
  return statementOf(raw, reads, raw, raw.background);
};

// The statements of one run of code: a script, a code block, or a code span.
const readSyntax = (raws: readonly RawStatement[]): Statement[] => {
  const code = raws.filter(({ syntax }) => syntax);
  const compounds = readCompounds(code);
  pairBrackets(code, compounds);
  return [
    ...code.flatMap((raw, n) => readStatement(raw, n, compounds)),
    ...raws.filter(({ syntax }) => !syntax).map(plainStatement),
  ];
};

const rawStatements = (
  segment: Segment,
  kind: StatementKind,
  syntax: boolean,
  drafts: Draft[],
): RawStatement[] =>
  drafts.map(({ start, end, commands, background }) => ({
    kind,
    syntax,
    segment,
    start,
    end,
    background,
    commands: commands.map(({ words, substitutions, end: commandEnd }) => ({
      tokens: syntax && words.some(({ brackets }) => brackets) ? words.flatMap(wordTokens) : words,
      end: commandEnd,
      substitutions,
    })),
  }));

// A comment is read again as shell, and so is a comment inside it, until one holds no `#`.
const segmentStatements = (
  first: Segment,
  shell: boolean,
  firstKind: StatementKind,
  syntax: boolean,
): RawStatement[] => {
  const statements: RawStatement[] = [];
  let segment: Segment | undefined = first;
  let kind = firstKind;
  while (segment) {
    if (shell && kind !== "comment" && /^\s*\/\//u.test(segment.text)) {
      const at: number = segment.text.indexOf("//") + 2;
      segment = { ...segment, text: segment.text.slice(at), index: segment.index + at };
      kind = "comment";
      continue;
    }
    const { drafts, commentAt } = split(segment.text, shell);
    const reads = syntax && kind !== "comment";
    for (const raw of rawStatements(segment, kind, reads, drafts)) statements.push(raw);
    segment =
      commentAt === undefined
        ? undefined
        : { ...segment, text: segment.text.slice(commentAt), index: segment.index + commentAt };
    shell = true;
    kind = "comment";
  }
  return statements;
};

const codeStatements = (lines: Segment[]): Statement[] =>
  readSyntax(
    codeSegments(lines).flatMap((segment) => segmentStatements(segment, true, "code", true)),
  );

const linesOf = (text: string): Segment[] => {
  let index = 0;
  return text.split("\n").map((line, i) => {
    const entry = { text: line, line: i + 1, index };
    index += line.length + 1;
    return entry;
  });
};

const CONTINUED = /(?<!\\)(?:\\\\)*\\$/u;
const COMMENT_LINE = /^\s*(?:#|\/\/)/u;

// The last line that trailing backslashes join to the line at `start`, before comments end any.
const continuedRun = (lines: Segment[], start: number): number => {
  let end = start;
  while (end < lines.length && CONTINUED.test(lines[end]!.text)) end++;
  return Math.min(end, lines.length - 1);
};

const pieceOf = (line: Segment, head: boolean, strip: boolean): string => {
  const text = head ? line.text : line.text.trimStart();
  return strip ? text.slice(0, -1) : text;
};

// Joins lines into one segment. Each line but the last drops its continuing backslash.
const joinLines = (lines: Segment[], stripLast: boolean): Segment => ({
  text: lines.map((line, k) => pieceOf(line, k === 0, k < lines.length - 1 || stripLast)).join(""),
  line: lines[0]!.line,
  index: lines[0]!.index,
});

// A comment runs to the end of its line, so a backslash inside one does not continue it. One
// splitter reads the joined run once, and starts afresh after each line that a comment ends.
const runSegments = (lines: Segment[], segments: Segment[]): void => {
  const continued = lines.map(({ text }) => CONTINUED.test(text));
  const pieces = lines.map((line, n) => pieceOf(line, n === 0, continued[n]!));
  const ends: number[] = [];
  let length = 0;
  for (const piece of pieces) ends.push((length += piece.length));
  const run = pieces.join("");
  let start = 0;
  let s = splitter(run, true);
  // The segment's first two characters past blanks, which say whether the whole segment is a comment.
  let lead = "";
  for (let n = 0; n < lines.length; n++) {
    if (lead.length < 2) lead = (lead + pieces[n]!).trimStart().slice(0, 2);
    // A line that does not continue ends its segment, so only a continued one needs the scan.
    const joins = continued[n]! && scan(s, ends[n]!) === undefined && !COMMENT_LINE.test(lead);
    if (joins && n < lines.length - 1) continue;
    segments.push(joinLines(lines.slice(start, n + 1), joins));
    start = n + 1;
    s = { ...splitter(run, true), from: ends[n]!, at: ends[n]! };
    lead = "";
  }
};

const codeSegments = (lines: Segment[]): Segment[] => {
  const segments: Segment[] = [];
  for (let first = 0; first < lines.length;) {
    const last = continuedRun(lines, first);
    runSegments(lines.slice(first, last + 1), segments);
    first = last + 1;
  }
  return segments;
};

const TABLE_ROW = /^\s*\|/u;

// Widens a code span's [from, to) over its backtick delimiters, back to no earlier than `kept`.
const withBackticks = (text: string, from: number, to: number, kept: number): [number, number] => {
  let first = from;
  let past = to;
  while (first > kept && text[first - 1] === "`") first--;
  while (text[past] === "`") past++;
  return [first, past];
};

// A table row's pipes separate cells, so only its inline code is shell text. `inline` is sorted,
// and `cursor` skips the spans that end before this line, so each span is read once per line.
const proseSegments = (
  { text, line, index }: Segment,
  inline: Span[],
  cursor: { at: number },
): { sentence: Segment[]; spans: Segment[] } => {
  const end = index + text.length;
  while (cursor.at < inline.length && inline[cursor.at]!.end <= index) cursor.at++;
  const spans: Segment[] = [];
  const parts: string[] = [];
  let kept = 0;
  for (let k = cursor.at; k < inline.length && inline[k]!.start < end; k++) {
    const span = inline[k]!;
    if (span.end <= index) continue;
    const from = Math.max(span.start, index) - index;
    const to = Math.min(span.end, end) - index;
    spans.push({ text: text.slice(from, to), line, index: index + from });
    const [first, past] = withBackticks(text, from, to, kept);
    parts.push(text.slice(kept, first), ";".padEnd(past - first));
    kept = past;
  }
  parts.push(text.slice(kept));
  const sentence = TABLE_ROW.test(text) ? [] : [{ text: parts.join(""), line, index }];
  return { sentence, spans };
};

const markdownStatements = (text: string, map: MarkdownMap): Statement[] => {
  const lines = linesOf(text);
  const statements: Statement[] = [];
  for (const block of map.codeBlocks) {
    const body = lines.slice(block.line - 1, block.line - 1 + block.lines);
    for (const statement of codeStatements(body)) statements.push(statement);
  }
  const inline = map.spans("inline").toSorted((x, y) => x.start - y.start);
  const cursor = { at: 0 };
  for (const line of lines.filter((segment) => !map.isCode(segment.index))) {
    const { sentence, spans } = proseSegments(line, inline, cursor);
    for (const [segments, syntax] of [
      [sentence, false],
      [spans, true],
    ] as const) {
      for (const segment of segments) {
        statements.push(...readSyntax(segmentStatements(segment, false, "prose", syntax)));
      }
    }
  }
  return statements;
};

// With a map the text is Markdown: its code blocks are shell text, and its prose names commands.
export const shellStatements = (text: string, map?: MarkdownMap): Statement[] =>
  (map ? markdownStatements(text, map) : codeStatements(linesOf(text))).toSorted(
    (a, b) => a.index - b.index,
  );
