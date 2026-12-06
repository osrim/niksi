// What the text before each position of one line says about a write to a settings file. One pass
// over the line answers every match on it, so a line full of matches still scans in linear time.

const QUOTES = new Set(["'", '"']);
const SPACE = /\s/u;
const WORD = /\w/u;
const FLAG = /[\w-]/u;
const LETTER = /\p{L}/u;
const WRITE_VERB = /(?:add|write|edit|modify|append|set|update|change)\b/iuy;
const SENTENCE_END = new Set([".", "!", "?"]);

const isBlank = (ch: string): boolean => ch === " " || ch === "\t";
const isPathChar = (ch: string): boolean => !SPACE.test(ch) && !`"'<>|;&`.includes(ch);

// Where `>` stands outside quotes and escapes, as the shell reads it, and not as the second `>` of `>>`.
const unquotedArrows = (line: string): number[] => {
  const found: number[] = [];
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === "\\" && quote !== "'") {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (QUOTES.has(ch)) quote = ch;
    else if (ch === ">" && line[i - 1] !== ">") found.push(i);
  }
  return found;
};

// The end of the path a redirect at `at` writes into: `>`, blanks, a quote, then path characters.
const redirectEnd = (line: string, at: number): number => {
  let i = at + 1;
  if (line[i] === ">") i++;
  while (i < line.length && isBlank(line[i]!)) i++;
  if (i < line.length && QUOTES.has(line[i]!)) i++;
  while (i < line.length && isPathChar(line[i]!)) i++;
  return i;
};

// Not a redirect: a Markdown quote at the line start, an arrow such as ` -> `, or an HTML tag.
const markRedirects = (line: string, writes: Uint8Array): void => {
  const arrows = unquotedArrows(line);
  let next = 0;
  let seen = false;
  let wordStart = 0;
  let wordHasTag = false;
  for (let i = 0; i < line.length && next < arrows.length; i++) {
    if (i === arrows[next]) {
      next++;
      const word = line.slice(wordStart, i);
      const redirect = seen && line[i - 1] !== "<" && word !== "-" && word !== "=" && !wordHasTag;
      if (redirect) writes.fill(1, i + 1, redirectEnd(line, i) + 1);
    }
    const ch = line[i]!;
    if (SPACE.test(ch)) {
      wordStart = i + 1;
      wordHasTag = false;
    } else {
      seen = true;
      if (ch === "<") wordHasTag = true;
    }
  }
};

// The states of `tee` followed by flags, blanks, an optional quote, and a path.
const T = 1;
const TE = 2;
const TEE = 4;
const BLANKS = 8;
const DASH = 16;
const FLAG_CHARS = 32;
const QUOTE = 64;
const PATH = 128;
const ACCEPTING = TEE | BLANKS | FLAG_CHARS | QUOTE | PATH;

const teeStep = (state: number, ch: string, wordBefore: boolean): number => {
  let next = 0;
  if (state & T && ch === "e") next |= TE;
  if (state & TE && ch === "e") next |= TEE;
  if (state & (TEE | BLANKS | FLAG_CHARS)) {
    if (isBlank(ch)) next |= BLANKS;
    else if (QUOTES.has(ch)) next |= QUOTE;
  }
  if (state & BLANKS && ch === "-") next |= DASH;
  if (state & (DASH | FLAG_CHARS) && FLAG.test(ch)) next |= FLAG_CHARS;
  if (state & (TEE | BLANKS | FLAG_CHARS | QUOTE | PATH) && isPathChar(ch)) next |= PATH;
  if (ch === "t" && !wordBefore) next |= T;
  return next;
};

const markTee = (line: string, writes: Uint8Array): void => {
  let state = 0;
  for (let i = 0; i < line.length; i++) {
    state = teeStep(state, line[i]!, i > 0 && WORD.test(line[i - 1]!));
    if (state & ACCEPTING) writes[i + 1] = 1;
  }
};

// For each position, where its sentence starts: after the last `.`, `!`, or `?` and the blanks after it.
const sentenceStarts = (line: string): Int32Array => {
  const starts = new Int32Array(line.length + 1);
  let start = 0;
  for (let i = 0; i <= line.length; i++) {
    if (i > 0 && SENTENCE_END.has(line[i - 1]!) && i < line.length && SPACE.test(line[i]!)) {
      while (i < line.length && SPACE.test(line[i]!)) starts[i++] = start;
      start = i;
    }
    starts[i] = start;
  }
  return starts;
};

const isLetterAt = (line: string, i: number): boolean =>
  LETTER.test(String.fromCodePoint(line.codePointAt(i)!));

const nextLetters = (line: string): Int32Array => {
  const next = new Int32Array(line.length + 1).fill(line.length);
  for (let i = line.length - 1; i >= 0; i--) next[i] = isLetterAt(line, i) ? i : next[i + 1]!;
  return next;
};

export interface SettingsLine {
  start: number;
  end: number;
  // The text before `index` redirects or tees into the path that ends at `index`.
  writesAt: (index: number) => boolean;
  // The sentence before `index` opens with a verb such as "add" or "edit".
  opensWithWrite: (index: number) => boolean;
}

const readLine = (text: string, at: number): SettingsLine => {
  const start = text.lastIndexOf("\n", at - 1) + 1;
  const newline = text.indexOf("\n", at);
  const end = newline === -1 ? text.length : newline;
  const line = text.slice(start, end);
  const writes = new Uint8Array(line.length + 1);
  markRedirects(line, writes);
  markTee(line, writes);
  const sentences = sentenceStarts(line);
  const letters = nextLetters(line);
  return {
    start,
    end,
    writesAt: (index) => writes[index - start] === 1,
    opensWithWrite: (index) => {
      WRITE_VERB.lastIndex = letters[sentences[index - start]!]!;
      return WRITE_VERB.test(line) && WRITE_VERB.lastIndex <= index - start;
    },
  };
};

let last: { text: string; line: SettingsLine } | undefined;

// Matches on one line arrive in order, so the last line read answers each match after the first.
export const settingsLine = (text: string, index: number): SettingsLine => {
  if (last?.text === text && last.line.start <= index && index <= last.line.end) return last.line;
  last = { text, line: readLine(text, index) };
  return last.line;
};
