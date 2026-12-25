import { lineAt, linesAround, lineText } from "../skill/text.ts";
import type { Quote } from "./index.ts";
import { maskedPlaces } from "./masked-place.ts";
import type { TextFile } from "./skill-text.ts";

export interface Phrase {
  index: number;
  phrase: string;
}

// The words to show for each phrase of a file. A secret can span lines, so they come from the masked
// file, whose lines keep their numbers. When masking changed the phrase or left its place unsure, the
// quote is the masked line, without a length, so nothing is marked.
export const phraseQuotes = (file: TextFile, phrases: Phrase[]): Quote[] => {
  if (phrases.length === 0) return [];
  const { text, maskedText } = file;
  const placeOf = maskedPlaces(text, maskedText);
  // One text after the other, since `lineAt` keeps the lines of the last text only.
  const found = phrases.map(({ index, phrase }) => {
    const start = placeOf(index);
    const last = placeOf(index + phrase.length - 1);
    const shown = start !== undefined && last !== undefined && maskedText.slice(start, last + 1);
    return shown === phrase
      ? { start: start!, end: last! + 1 }
      : { line: lineAt(text, index), column: index - linesAround(text, index, index).start };
  });
  return found.map((place, nth) => {
    const { phrase } = phrases[nth]!;
    if (place.start === undefined) {
      const masked = lineText(maskedText, place.line);
      return { text: masked, at: Math.min(place.column, masked.length), phrase };
    }
    const around = linesAround(maskedText, place.start, place.end);
    return {
      text: around.text,
      at: place.start - around.start,
      length: place.end - place.start,
      phrase,
    };
  });
};
