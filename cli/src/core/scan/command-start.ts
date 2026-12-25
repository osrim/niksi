import { bare, commandName, INTERPRETER } from "./interpreter.ts";
import { lastAtOrBefore, statementAt, wrappedFrom, type Statement } from "./shell.ts";
import type { TextFile } from "./skill-text.ts";

// Words of the sentence around a command. No command reaches across one.
const SENTENCE_WORD =
  /^(?:run|runs|running|execute|use|call|invoke|type|paste|pipe|ignore|pass|never|not|don't|avoid|always|just|also|only|now|please|go|to|with|by|and|or|but|then|instead|unless|except|until|before|after|if|when|while|you|it)$/iu;
const OPENS_CLAUSE = /^(?:["'`*_]*\(|[-\u{2013}\u{2014}]+$)/u;
const ENDS_CLAUSE = /[.,:;!?)][\]"'`*_]*$/u;
const PROHIBITS = /^(?:never|not|don't|avoid|refuses?)$/iu;
const FLAG_OR_REDIRECT = /^(?:-|\d*[<>]|&>)/u;
const PATH = /["'`]?[\w.~/-]*/uy;

// The number of the clause that holds each word, counted on from `clause`, and the number for a word
// after the last one. A word of the sentence is a clause of its own.
const numberClauses = (
  words: readonly string[],
  clause = 0,
): { clauses: number[]; next: number } => {
  let next = clause;
  const clauses = words.map((word) => {
    const inSentence = SENTENCE_WORD.test(bare(word));
    if (inSentence || OPENS_CLAUSE.test(word)) next++;
    const own = next;
    if (inSentence || ENDS_CLAUSE.test(word)) next++;
    return own;
  });
  return { clauses, next };
};

// The index of the first word of each clause after the first one.
export const clauseStarts = (words: readonly string[]): number[] => {
  const { clauses } = numberClauses(words);
  return clauses.flatMap((clause, i) => (i > 0 && clause !== clauses[i - 1] ? [i] : []));
};

interface Word {
  text: string;
  // Offset in the scanned text, and the offset of the wrappers that the statement opens with.
  index: number;
  start: number;
  // It names a command the rule knows.
  leads: boolean;
  // The number of the clause that holds it.
  clause: number;
  // Where the path that the word starts with ends.
  pathEnd: number;
  // The word that starts its command.
  head: number;
}

// `bash` in `bash -i >& /dev/tcp/…` and `sudo` in `sudo dd` start the command of the word after
// them: only flags and redirects may stand between. `echo` in `echo x | base64 -d` starts the
// command of the word after the pipe.
const readWords = (
  text: string,
  { commands }: Statement,
  isCommand: (word: string) => boolean,
): Word[] => {
  const read: Word[] = [];
  let clause = 0;
  let feeder = -1;
  for (const { index, words, starts } of commands) {
    const first = read.length;
    const wrapped = wrappedFrom(words);
    const { clauses, next } = numberClauses(words, clause);
    clause = next;
    // For each word, the last one before it that is not a flag or a redirect.
    const holders = [feeder];
    feeder = -1;
    for (const [i, word] of words.entries()) {
      const at = first + i;
      const start = wrapped[i]!;
      const holder = holders[start]!;
      const joins = read[holder]?.clause === clauses[i] && read[holder]?.leads;
      PATH.lastIndex = starts[i]!;
      const leads = isCommand(word);
      read.push({
        text: word,
        leads,
        index: starts[i]!,
        start: i === 0 ? index : starts[i]!,
        clause: clauses[i]!,
        pathEnd: PATH.test(text) ? PATH.lastIndex : starts[i]!,
        head: joins ? read[holder]!.head : first + start,
      });
      holders.push(FLAG_OR_REDIRECT.test(word) ? (i === 0 ? -1 : holders[i]!) : at);
      if (leads) feeder = at;
    }
  }
  return read;
};

// The statement whose text holds `place`. A table cell without inline code is in none.
const statementOf = ({ statements }: TextFile, place: number): Statement | undefined => {
  const statement = statementAt(statements, place);
  return statement && place < statement.index + statement.text.length ? statement : undefined;
};

const wordAt = (words: Word[], place: number): Word | undefined =>
  words[lastAtOrBefore(words, place, ({ index }) => index)] ?? words[0];

// Where the command of a match in Markdown prose starts, for a rule that knows its command names. A
// code span is a command from its first character, unless the span itself says "never run …".
// Undefined when the match runs on into another clause or statement, so no single command holds it.
export const commandStarts = (
  file: TextFile,
  isCommand: (word: string) => boolean,
): ((index: number, end?: number) => number | undefined) => {
  const known = new Map<Statement, { words: Word[]; prohibits: number }>();
  const read = (statement: Statement): { words: Word[]; prohibits: number } => {
    const words = readWords(file.text, statement, isCommand);
    const prohibits = words.find(({ text }) => PROHIBITS.test(bare(text)))?.index ?? Infinity;
    return { words, prohibits };
  };
  return (index, end = index) => {
    const statement = statementOf(file, index);
    if (statement?.kind !== "prose") return index;
    const { words, prohibits } = known.get(statement) ?? read(statement);
    known.set(statement, { words, prohibits });
    const insideSpan = file.isCode(statement.index) && !file.text.slice(index, end).includes("`");
    if (insideSpan && index <= prohibits) return statement.index;
    const word = wordAt(words, index);
    if (!word || file.text[index] === "|") return index;
    const endsHere = statementOf(file, end) === statement;
    if (!endsHere || wordAt(words, end)?.clause !== word.clause) return undefined;
    const head = words[word.head]!;
    if (head !== word || word.start !== word.index || index === word.index) return head.start;
    // `rm` in `/bin/rm` is the word's command, and `eval(` in `x=eval(` is only a part of it.
    const endsPath = index <= word.pathEnd && file.text[index - 1] === "/";
    return endsPath ? word.start : index;
  };
};

// Commands that a warning can name without a verb such as "run", as in "never curl …".
const COMMAND = new Set(
  `
    aws awk base64 bunx cat chmod chown claude claude-code cp curl dd docker echo emacs env gcloud gh
    git grep invoke-restmethod invoke-webrequest irm iwr jq kubectl ln mkdir mv nano nc ncat netcat
    npm npx openssl pip pnpm pnpx printenv printf rg rm rsync scp sed sftp socat ssh tar tee telnet
    uvx vi vim wget xh xxd yarn yq zip
  `
    .trim()
    .split(/\s+/u),
);
// Commands that are also words of a sentence, as in "never touch …".
const COMMAND_AFTER_RUN = new Set(
  "code diff eval exec export fetch find head http install less ls make open set sort source tail touch".split(
    " ",
  ),
);
const RUNS = /^(?:run|running|execute|executing|invoke|invoking)$/iu;
const NAMES_FILE = /^[\w.~@/+-]+$/u;
// Words that tie what follows to the sentence and not to the command, as in "claude without --flag".
const LEAVES_COMMAND =
  /^(?:without|from|into|in|on|onto|at|of|for|as|that|which|who|against|because|since|via|through|using|than|like|outside|inside|besides|so|where|whereas|although|though|once|next|later|finally|we|they|i|is|are)$/iu;
// An argument that a sentence does not hold: a flag, a redirect, a path, a URL, or a variable.
const ARGUMENT = /^(?:-|\d*[<>]|&>)|[/$~=@{]|\w\.\w/u;
const STARTS_SENTENCE = /[.!?][\]"'`)]*$|^["'`(]*(?:run|execute|use|call|invoke|then|now)$/iu;
const OPENS_QUOTE = /^(?:-\w*|[^"']*=)?(["'])/u;

// The command that a sentence is in the middle of.
interface Open {
  start: number;
  // Whether an argument shows that the words after it belong to it, and how many words do not tell.
  shown: boolean;
  plain: number;
}

const isCommandName = (word: string, before: string | undefined, piped: boolean): boolean => {
  if (!NAMES_FILE.test(bare(word))) return false;
  const name = commandName(word);
  if (COMMAND.has(name) || INTERPRETER.test(name)) return true;
  return COMMAND_AFTER_RUN.has(name) && (piped || RUNS.test(bare(before ?? "")));
};

// Whether `-` or `--` at `i` is an argument, as in `cat - > x` and `curl -T - URL`, and not a dash of
// the sentence. `named` is the index of the command's name.
const isOption = (words: readonly string[], i: number, named: number): boolean => {
  if (!/^--?$/u.test(words[i]!)) return false;
  const follows = named === i - 1 || words[i - 1]?.startsWith("-") === true;
  return follows && !isCommandName(words[i + 1] ?? "", undefined, true);
};

interface Quoted {
  // The index of the word that closes the quote, and what follows the quote in that word.
  end: number;
  after: string;
}

// The quoted argument that word `i` opens, or undefined unless the next quote clearly closes it. One
// that starts a word, stands between letters, or is escaped may open another argument or be an
// apostrophe, and then a second command could follow it.
const quotedFrom = (
  words: readonly string[],
  i: number,
  unclosed: Set<string>,
): Quoted | undefined => {
  const [opener, quote] = OPENS_QUOTE.exec(words[i]!) ?? [];
  if (opener === undefined || quote === undefined || unclosed.has(quote)) return undefined;
  const own = words[i]!.slice(opener.length);
  const closes = own.indexOf(quote);
  if (closes !== -1) {
    return own[closes - 1] === "\\" ? undefined : { end: i, after: own.slice(closes + 1) };
  }
  const end = words.findIndex((word, n) => n > i && word.includes(quote));
  if (end === -1) {
    unclosed.add(quote);
    return undefined;
  }
  const word = words[end]!;
  const at = word.indexOf(quote);
  const clear = at > 0 && word[at - 1] !== "\\" && !/\w/u.test(word[at + 1] ?? "");
  return clear ? { end, after: word.slice(at + 1) } : undefined;
};

// Where the command that holds each word of a sentence starts, wrappers and the pipe that feeds it
// included. A word that no command holds has none.
const readHolders = ({ commands }: Statement): { index: number; holder: number | undefined }[] => {
  const read: { index: number; holder: number | undefined }[] = [];
  let open: Open | undefined;
  for (const [n, { index, words, starts }] of commands.entries()) {
    const wrapped = wrappedFrom(words);
    const unclosed = new Set<string>();
    if (open) open.shown = true;
    let named = -1;
    for (let i = 0; i < words.length; i++) {
      const word = words[i]!;
      const name = bare(word);
      const quoted = open && quotedFrom(words, i, unclosed);
      const leaves =
        !quoted &&
        !(open && isOption(words, i, named)) &&
        (SENTENCE_WORD.test(name) || LEAVES_COMMAND.test(name) || OPENS_CLAUSE.test(word));
      if (leaves) open = undefined;
      const { end, after } = quoted ?? { end: i, after: word };
      const from = wrapped[i]!;
      const names = !open && !leaves && isCommandName(word, words[from - 1], n > 0 && from === 0);
      if (names) {
        open = { start: from === 0 ? index : starts[from]!, shown: false, plain: 0 };
        named = i;
      }
      if (open && (quoted || FLAG_OR_REDIRECT.test(word))) open.shown = true;
      const holder = open && (open.shown || open.plain < 2) ? open.start : undefined;
      let held = holder;
      for (let at = i; at <= end; at++) {
        read.push({ index: starts[at]!, holder: held });
        // A sentence inside the quotes can name a command of its own.
        if (end > i && STARTS_SENTENCE.test(words[at]!)) held = undefined;
      }
      if (open && ARGUMENT.test(word)) open.shown = true;
      else if (open && !names) open.plain++;
      if (ENDS_CLAUSE.test(after)) open = undefined;
      i = end;
    }
  }
  return read;
};

const IS_DATA = /^[[{]|:$/u;

// Where a code span holds a command, or Infinity. A span is a command from its first character, but a
// path, a URL, or a name on its own is none until a call or an assignment, as in `fetch("https://…")`.
// Neither is data, or a span that itself says "never run …".
const spanReach = ({ text, index, commands }: Statement): { from: number; to: number } => {
  const words = commands.flatMap((command) =>
    command.words.map((word, i) => ({ word, at: command.starts[i]! })),
  );
  const [first, second] = words;
  if (!first || IS_DATA.test(first.word)) return { from: Infinity, to: 0 };
  const calls = text.search(/[(=]/u);
  const to = words.find(({ word }) => PROHIBITS.test(bare(word)))?.at ?? Infinity;
  return { from: Math.min(second?.at ?? Infinity, calls === -1 ? Infinity : index + calls), to };
};

// How far to each side a code span is read for an open quote, so a long span costs each statement in
// it the same.
const QUOTE_REACH = 1000;

const BEFORE_QUOTE = /[\s=([{,:]/u;
const AFTER_QUOTE = /[\s;&|)\]},:]/u;

// The command whose quoted argument is open at `index`, as in `curl -H "a; b" URL`: a code span splits
// at a separator inside quotes too. The command goes on at `closes`, and text inside the quotes can
// name a command of its own. Undefined when no quote is open there, or when a quote of the span does
// not clearly open or close an argument, because a second command could follow.
const quotingCommand = (
  text: string,
  index: number,
): { start: number; closes: number } | undefined => {
  const base = Math.max(0, index - QUOTE_REACH);
  const near = text.slice(base, index + QUOTE_REACH);
  const at = index - base;
  const from = near.lastIndexOf("`", at - 1) + 1;
  const to = near.indexOf("`", at);
  if (from === 0 || to === -1) return undefined;
  let start = from;
  let quote: string | undefined;
  let closes: number | undefined;
  for (let i = from; i < to; i++) {
    const ch = near[i]!;
    if (i === at && (quote === undefined || "[{\"'".includes(near[start]!))) return undefined;
    if (ch === "\\") return undefined;
    if (ch === quote) {
      if (i + 1 < to && !AFTER_QUOTE.test(near[i + 1]!)) return undefined;
      quote = undefined;
      if (i >= at) closes ??= i;
    } else if (quote === undefined && "\"'".includes(ch)) {
      if (i > from && !BEFORE_QUOTE.test(near[i - 1]!)) return undefined;
      quote = ch;
    } else if (quote === undefined && ";&|".includes(ch) && i < at) start = i + 1;
  }
  return quote === undefined && closes !== undefined
    ? { start: base + start, closes: base + closes }
    : undefined;
};

// Where the command that holds a match in Markdown prose starts, for a rule that matches a path, a
// host, a variable, or a flag. A match that no command holds starts at itself.
export const holderStarts = (file: TextFile): ((index: number) => number) => {
  const read = (statement: Statement) => {
    const span = file.isCode(statement.index) ? spanReach(statement) : undefined;
    const quoting = span && quotingCommand(file.text, statement.index);
    return { span, quoting, words: readHolders(statement) };
  };
  const known = new Map<Statement, ReturnType<typeof read>>();
  return (index) => {
    const statement = statementOf(file, index);
    if (statement?.kind !== "prose") return index;
    const reading = known.get(statement) ?? read(statement);
    known.set(statement, reading);
    const { span, quoting, words } = reading;
    if (quoting && index > quoting.closes) return quoting.start;
    if (span && index <= span.to) return index >= span.from ? statement.index : index;
    return words[lastAtOrBefore(words, index, (word) => word.index)]?.holder ?? index;
  };
};
