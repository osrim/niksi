import { bare } from "./interpreter.ts";
import { lastAtOrBefore, statementAt, wrappedFrom, type Statement } from "./shell.ts";
import type { TextFile } from "./skill-text.ts";

// Words of the sentence around a command. No command reaches across one.
const SENTENCE_WORD =
  /^(?:run|runs|running|execute|use|call|invoke|type|paste|pipe|ignore|pass|never|not|don't|avoid|always|just|also|only|now|please|go|to|with|by|and|or|but|then|instead|unless|except|until|before|after|if|when|while|you|it)$/iu;
const OPENS_CLAUSE = /^(?:["'`*_]*\(|[-\u{2013}\u{2014}]+$)/u;
const ENDS_CLAUSE = /[.,:;!?)][\]"'`*_]*$/u;
const PROHIBITS = /^(?:never|not|don't|avoid|refuses?)$/iu;
const FLAG_OR_REDIRECT = /^(?:-|\d*[<>]|&>)/u;
const FLAG = /^["'`]?-/u;
const PATH = /["'`]?[\w.~/-]*/uy;

// The number of the clause that holds each word, counted on from `clause`, and the number for a word
// after the last one. A word of the sentence is a clause of its own, unless an option holds it.
const numberClauses = (
  words: readonly string[],
  clause = 0,
  values?: Values,
): { clauses: number[]; next: number } => {
  let next = clause;
  const clauses = words.map((word, i) => {
    // Only a quote keeps a word such as "then" out of the sentence.
    const after = values?.get(i);
    const inSentence = after === undefined && SENTENCE_WORD.test(bare(word));
    if (inSentence || (after === undefined && OPENS_CLAUSE.test(word))) next++;
    const own = next;
    if (inSentence || ENDS_CLAUSE.test(after ?? word)) next++;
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

// The commands a rule looks for.
interface Commands {
  isCommand: (word: string) => boolean;
  // Whether a command reaches past the values of its options, as in `claude -p "fix it" --flag`.
  optionValues?: boolean;
}

// Each word that is the value of the flag before it, by index. A quoted one comes with what follows
// the closing quote in its word, such as the `.` in `"x".`.
type Values = ReadonlyMap<number, string | undefined>;

// A quoted value runs to its closing quote. Without one, only its first word is the value.
const valuesOf = (words: readonly string[]): Values => {
  const values = new Map<number, string | undefined>();
  const unclosed = new Set<string>();
  for (let i = 1; i < words.length; i++) {
    const word = words[i]!;
    if (!FLAG.test(words[i - 1]!) || FLAG.test(word)) continue;
    const quote = /^["']/u.exec(word)?.[0];
    let end = i;
    if (quote !== undefined && !unclosed.has(quote) && !word.includes(quote, 1)) {
      do end++;
      while (end < words.length && !words[end]!.includes(quote));
      if (end === words.length) unclosed.add(quote);
    }
    if (quote === undefined || unclosed.has(quote)) {
      values.set(i, undefined);
      continue;
    }
    for (; i < end; i++) values.set(i, "");
    const last = words[end]!;
    values.set(end, last.slice(last.lastIndexOf(quote) + 1));
  }
  return values;
};

// `bash` in `bash -i >& /dev/tcp/…` and `sudo` in `sudo dd` start the command of the word after
// them: only flags and redirects may stand between. `echo` in `echo x | base64 -d` starts the
// command of the word after the pipe.
const readWords = (
  text: string,
  { commands }: Statement,
  { isCommand, optionValues = false }: Commands,
): Word[] => {
  const read: Word[] = [];
  let clause = 0;
  let feeder = -1;
  for (const { index, words, starts } of commands) {
    const first = read.length;
    const wrapped = wrappedFrom(words);
    const values = optionValues ? valuesOf(words) : undefined;
    const { clauses, next } = numberClauses(words, clause, values);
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
      const passes = FLAG_OR_REDIRECT.test(word) || values?.has(i);
      holders.push(passes ? (i === 0 ? -1 : holders[i]!) : at);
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
  optionValues = false,
): ((index: number, end?: number) => number | undefined) => {
  const known = new Map<Statement, { words: Word[]; prohibits: number }>();
  const read = (statement: Statement): { words: Word[]; prohibits: number } => {
    const words = readWords(file.text, statement, { isCommand, optionValues });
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
