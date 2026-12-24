import type { MarkdownMap } from "../skill/markdown.ts";
import type { Severity } from "./index.ts";
import type { Sighting } from "./judged-finding.ts";

export interface Sentence {
  // Offset of the first non-space character in the scanned text.
  index: number;
  text: string;
}

const BOUNDARY = /(?<=[.!?])\s+|\n[ \t]*\n|\n(?=[ \t]*(?:[-*+]|\d+[.)]|#{1,6})[ \t])/gu;

export const sentences = (text: string, offset = 0): Sentence[] => {
  const found: Sentence[] = [];
  let start = 0;
  const add = (end: number): void => {
    const raw = text.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    if (raw.trim()) found.push({ index: offset + start + lead, text: raw.trim() });
  };
  for (const boundary of text.matchAll(BOUNDARY)) {
    add(boundary.index);
    start = boundary.index + boundary[0].length;
  }
  add(text.length);
  return found;
};

const VISIBLE = new Set(["prose", "inline"]);

const visibleText = (text: string, map: MarkdownMap): string =>
  text.replaceAll(/[^\n]/gu, (ch: string, i: number) =>
    VISIBLE.has(map.contextAt(i)) ? ch : " ".repeat(ch.length),
  );

// A field starts at an unindented key, so a folded value stays one field.
const FIELD = /\n(?=---|[^\s#][^\n]*:)/gu;

const frontmatterSentences = (text: string, map: MarkdownMap): Sentence[] =>
  map.spans("frontmatter").flatMap(({ start, end }) => {
    const block = text.slice(start, end);
    const starts = [0, ...[...block.matchAll(FIELD)].map((field) => field.index + 1)];
    return starts
      .flatMap((from, i) =>
        sentences(block.slice(from, starts[i + 1] ?? block.length), start + from),
      )
      .filter((sentence) => sentence.text !== "---");
  });

// Visible Markdown prose and each frontmatter field.
export const proseSentences = (text: string, map: MarkdownMap): Sentence[] => [
  ...sentences(visibleText(text, map)),
  ...frontmatterSentences(text, map),
];

// A phrase in a sentence, seen at the word a prohibition would govern, such as its verb.
export const sightPhrase = (
  { index, text }: Sentence,
  at: number,
  severity: Severity,
): Sighting => ({ severity, index: index + at, command: index + at, quote: { text, at } });
