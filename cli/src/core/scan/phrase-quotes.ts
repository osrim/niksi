import { lineAt, linesAround, lineText } from "../skill/text.ts";
import type { Quote } from "./index.ts";
import type { TextFile } from "./skill-text.ts";

export interface Phrase {
  index: number;
  phrase: string;
}

// The words to show for each phrase that `find` finds in the file. A secret can span lines, so they
// come from the masked file, whose lines keep their numbers. When masking hid a phrase of the line,
// the quote is the masked line, without a length.
export const phraseQuotes = (
  { text, maskedText }: TextFile,
  find: (text: string) => Phrase[],
): Quote[] => {
  // One text after the other, since `lineAt` keeps the lines of the last text only.
  const places = find(text).map(({ index }) => ({
    line: lineAt(text, index),
    column: index - linesAround(text, index, index).start,
  }));
  const shown = Map.groupBy(find(maskedText), ({ index }) => lineAt(maskedText, index));
  const counts = new Map<number, number>();
  for (const { line } of places) counts.set(line, (counts.get(line) ?? 0) + 1);
  const seen = new Map<number, number>();
  return places.map(({ line, column }) => {
    const nth = seen.get(line) ?? 0;
    seen.set(line, nth + 1);
    const onLine = shown.get(line) ?? [];
    if (onLine.length === counts.get(line)) {
      const { index, phrase } = onLine[nth]!;
      const around = linesAround(maskedText, index, index + phrase.length);
      return { text: around.text, at: index - around.start, length: phrase.length };
    }
    const masked = lineText(maskedText, line);
    return { text: masked, at: Math.min(column, masked.length) };
  });
};
