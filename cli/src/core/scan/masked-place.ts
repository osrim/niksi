import { lineOf, lineStarts } from "../skill/text.ts";
import { sharedLength } from "./redact.ts";
import { lastAtOrBefore } from "./shell.ts";

interface Word {
  index: number;
  text: string;
}

const wordsOf = (line: string): Word[] =>
  Array.from(line.matchAll(/\S+/gu), ({ 0: text, index }) => ({ index, text }));

const reversed = (text: string): string => text.split("").toReversed().join("");

// The two words side by side: how much they share at the start and at the end.
const compareWords = (word: Word, masked: Word) => ({
  word,
  masked,
  start: sharedLength(word.text, masked.text),
  end: sharedLength(reversed(word.text), reversed(masked.text)),
});

// Where a character of `text` is in `masked`, or undefined when masking may have moved or hidden it.
// Masking keeps the lines, and the words of each line. In a word with a mask, only what the two
// words share before the first mask or after the last one has a sure place.
export const maskedPlaces = (
  text: string,
  masked: string,
): ((index: number) => number | undefined) => {
  if (text === masked) return (index) => index;
  const starts = lineStarts(text);
  const maskedStarts = lineStarts(masked);
  if (starts.length !== maskedStarts.length) return () => undefined;
  // Matches come in text order, so the last line and the last word answer most of them.
  let line: { number: number; words: Word[]; masked: Word[] } | undefined;
  let pair: ReturnType<typeof compareWords> | undefined;
  return (index) => {
    const number = lineOf(starts, index);
    if (line?.number !== number) {
      const read = (from: string, at: readonly number[]) =>
        wordsOf(from.slice(at[number], at[number + 1]));
      line = { number, words: read(text, starts), masked: read(masked, maskedStarts) };
    }
    if (line.words.length !== line.masked.length) return undefined;
    const column = index - starts[number]!;
    const nth = lastAtOrBefore(line.words, column, (word) => word.index);
    const word = line.words[nth];
    if (!word) return undefined;
    if (pair?.word !== word) pair = compareWords(word, line.masked[nth]!);
    const from = maskedStarts[number]! + pair.masked.index;
    const offset = column - word.index;
    if (offset < pair.start) return from + offset;
    const left = word.text.length - offset;
    return left > 0 && left <= pair.end ? from + pair.masked.text.length - left : undefined;
  };
};
