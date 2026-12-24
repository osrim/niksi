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

const ASSIGNMENT = /^[A-Za-z_]\w*=/u;

// The index past the wrappers and assignments that start at `start`, collected into `wrappers`.
const wrappersEnd = (words: string[], start: number, wrappers: string[] = []): number => {
  let i = start;
  while (i < words.length) {
    const word = words[i]!;
    if (ASSIGNMENT.test(word)) {
      i++;
      continue;
    }
    const takesValue = WRAPPERS.get(word);
    if (!takesValue) break;
    wrappers.push(word);
    i++;
    while (words[i]?.startsWith("-")) i += takesValue.has(words[i]!) ? 2 : 1;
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

interface Draft {
  start: number;
  text: string;
  commands: Command[];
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
  commands: Command[];
  words: string[];
  starts: number[];
  substitutions: Substitution[];
  word: string | undefined;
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
    s.starts.push(i);
    s.word = "";
    s.fd = "digits";
  }
};

const append = (s: Splitter, chars: string, i: number): void => {
  touch(s, i);
  s.word += chars;
  for (const ch of chars) s.fd = nextFd(s.fd, ch);
};

// An unquoted `>` starts a redirect, so `url>file` is the word `url` and `>file`. A file
// descriptor such as the `2` in `2>err` stays with it.
const appendUnquoted = (s: Splitter, ch: string, i: number): void => {
  if (ch === ">" && s.word !== undefined && s.fd === "none") endWord(s);
  append(s, ch, i);
};

const endWord = (s: Splitter): void => {
  if (s.word !== undefined) s.words.push(s.word);
  s.word = undefined;
};

const endCommand = (s: Splitter, end: number): void => {
  endWord(s);
  if (s.commandStart >= 0) {
    const { words, wrappers } = skipWrappers(s.words);
    s.commands.push({
      index: s.commandStart,
      text: s.text.slice(s.commandStart, end).trim(),
      words: words.map(mapHome),
      starts: s.starts.slice(s.words.length - words.length),
      wrappers,
      substitutions: s.substitutions,
    });
  }
  s.words = [];
  s.starts = [];
  s.substitutions = [];
  s.commandStart = -1;
};

const endStatement = (s: Splitter, end: number, background = false): void => {
  endCommand(s, end);
  if (s.commands.length > 0) {
    s.drafts.push({
      start: s.statementStart,
      text: s.text.slice(s.statementStart, end).trim(),
      commands: s.commands,
      background,
    });
  }
  s.commands = [];
  s.statementStart = -1;
};

// A quote that opens or closes at the top level is dropped from the word.
const open = (s: Splitter, frame: Frame, chars: string, i: number): void => {
  if (s.stack.length === 0 && !frame.kind) touch(s, i);
  else append(s, chars, i);
  s.stack.push(frame);
};

const close = (s: Splitter, chars: string, i: number): void => {
  const frame = s.stack.pop()!;
  if (s.stack.length === 0 && !frame.kind) touch(s, i);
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
  return !/[<>]/u.test(previous) && (next === undefined || /\s/u.test(next));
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
  starts: [],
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

const draftStatements = (segment: Segment, kind: StatementKind, drafts: Draft[]): Statement[] =>
  drafts.map((draft): Statement => ({
    kind,
    line: segment.line,
    index: segment.index + draft.start,
    text: draft.text,
    commands: draft.commands.map((command) => ({
      ...command,
      index: segment.index + command.index,
      starts: command.starts.map((start) => segment.index + start),
      substitutions: command.substitutions.map((sub) => ({
        ...sub,
        index: segment.index + sub.index,
      })),
    })),
    background: draft.background,
  }));

// A comment is read again as shell, and so is a comment inside it, until one holds no `#`.
const segmentStatements = (
  first: Segment,
  shell: boolean,
  firstKind: StatementKind,
): Statement[] => {
  const statements: Statement[] = [];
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
    for (const statement of draftStatements(segment, kind, drafts)) statements.push(statement);
    segment =
      commentAt === undefined
        ? undefined
        : { ...segment, text: segment.text.slice(commentAt), index: segment.index + commentAt };
    shell = true;
    kind = "comment";
  }
  return statements;
};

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
): Segment[] => {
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
  return TABLE_ROW.test(text) ? spans : [{ text: parts.join(""), line, index }, ...spans];
};

const markdownStatements = (text: string, map: MarkdownMap): Statement[] => {
  const lines = linesOf(text);
  const statements: Statement[] = [];
  for (const block of map.codeBlocks) {
    const body = lines.slice(block.line - 1, block.line - 1 + block.lines);
    for (const segment of codeSegments(body)) {
      statements.push(...segmentStatements(segment, true, "code"));
    }
  }
  const inline = map.spans("inline").toSorted((x, y) => x.start - y.start);
  const cursor = { at: 0 };
  for (const line of lines.filter((segment) => !map.isCode(segment.index))) {
    for (const segment of proseSegments(line, inline, cursor)) {
      statements.push(...segmentStatements(segment, false, "prose"));
    }
  }
  return statements;
};

// With a map the text is Markdown: its code blocks are shell text, and its prose names commands.
export const shellStatements = (text: string, map?: MarkdownMap): Statement[] =>
  (map
    ? markdownStatements(text, map)
    : codeSegments(linesOf(text)).flatMap((segment) => segmentStatements(segment, true, "code"))
  ).toSorted((a, b) => a.index - b.index);
