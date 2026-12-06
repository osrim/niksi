import type { Detected, Severity } from "./index.ts";
import { hitMatch, invisibleHits, label, TAG_TEXT, type InvisibleHit } from "./invisible.ts";
import { excerpt } from "./redact.ts";
import { rank } from "./severity.ts";
import { plural } from "../plural.ts";

const ESCAPE =
  /\\u\{(\p{AHex}{1,6})\}|\\u(\p{AHex}{4})|\\U(\p{AHex}{8})|&#[xX](\p{AHex}{1,6});|&#(\d{1,7});|((?:%\p{AHex}{2})+)/gu;
const HINT = /[\\&%]/u;

// A cue starts a word or a camelCase part, as in `expect(`, `assertEqual`, or `isTest`.
const TEST_CUE =
  /\b(?:test|spec|expect|assert|fixture|TEST|SPEC|EXPECT|ASSERT|FIXTURE)|(?:Test|Spec|Expect|Assert|Fixture)/u;

const CRITICAL_TAGS = 4;
const NOUN = "escaped invisible character";
const CODES_LENGTH = 60;

const MAX_CODE_POINT = 0x10ffff;

const fromCodePoint = (hex: string | undefined, radix = 16): string | undefined => {
  const cp = hex === undefined ? undefined : Number.parseInt(hex, radix);
  return cp === undefined || cp > MAX_CODE_POINT ? undefined : String.fromCodePoint(cp);
};

// A UTF-16 escape decodes alone, so two in a row join into a surrogate pair.
const decodeEscape = (match: RegExpExecArray): string | undefined => {
  const [, braced, utf16, long, hex, decimal, percent] = match;
  if (utf16) return String.fromCharCode(Number.parseInt(utf16, 16));
  if (percent) {
    try {
      return decodeURIComponent(percent);
    } catch {
      return undefined;
    }
  }
  return fromCodePoint(braced ?? long ?? hex) ?? fromCodePoint(decimal, 10);
};

interface DecodedLine {
  text: string;
  // Whether each UTF-16 unit of `text` came from an escape.
  escaped: boolean[];
}

// In `\\u0041` the backslash before `u` is itself escaped, so the source holds the text `\u0041`.
const escapedBackslash = (line: string, index: number): boolean => {
  let count = 0;
  while (line[index - count - 1] === "\\") count++;
  return line[index] === "\\" && count % 2 === 1;
};

const decodeLine = (line: string): DecodedLine => {
  let text = "";
  const escaped: boolean[] = [];
  let at = 0;
  const append = (part: string, isEscape: boolean): void => {
    text += part;
    for (let i = 0; i < part.length; i++) escaped.push(isEscape);
  };
  for (const match of line.matchAll(ESCAPE)) {
    const decoded = escapedBackslash(line, match.index) ? undefined : decodeEscape(match);
    if (decoded === undefined) continue;
    append(line.slice(at, match.index), false);
    append(decoded, true);
    at = match.index + match[0].length;
  }
  append(line.slice(at), false);
  return { text, escaped };
};

interface Hit extends InvisibleHit {
  line: number;
}

const lineHits = (line: string, number: number): Hit[] => {
  if (!HINT.test(line) || TEST_CUE.test(line)) return [];
  const { text, escaped } = decodeLine(line);
  return invisibleHits(text)
    .filter((hit) => escaped[hit.index])
    .map((hit) => Object.assign(hit, { line: number }));
};

const cappedAtWarn = (hit: InvisibleHit): Severity => (hit.severity === "info" ? "info" : "warn");

export const escapedInvisibles = (text: string): Detected | undefined => {
  const hits = text.split("\n").flatMap((line, i) => lineHits(line, i + 1));
  if (hits.length === 0) return undefined;
  const tagRuns = hits.filter((hit) => hit.tags !== undefined);
  const printable = tagRuns.reduce((n, hit) => n + hit.tags!.printable, 0);
  const total = hits.reduce((n, hit) => n + hit.count, 0);
  // Tags split over several strings, as in `"\u{E0069}" + "\u{E0067}"`, decode as one text.
  if (printable >= CRITICAL_TAGS) {
    const codes = tagRuns.map((hit) => hit.code).join(", ");
    const tags = tagRuns.map((hit) => hit.tags!.text).join("");
    return {
      severity: "critical",
      line: tagRuns[0]!.line,
      detail: `${plural(total, NOUN)}: ${excerpt(codes, CODES_LENGTH)} (tags decode to "${tags.slice(0, TAG_TEXT)}")`,
      matches: hits.map((hit) => hitMatch(hit, hit.tags ? "critical" : cappedAtWarn(hit), NOUN)),
    };
  }
  const ranked = hits.toSorted((a, b) => rank(cappedAtWarn(b)) - rank(cappedAtWarn(a)));
  const sample = [...new Set(ranked.map(label))].slice(0, 5).join(", ");
  return {
    severity: cappedAtWarn(ranked[0]!),
    line: ranked[0]!.line,
    detail: `${plural(total, NOUN)}: ${sample}`,
    matches: hits.map((hit) => hitMatch(hit, cappedAtWarn(hit), NOUN)),
  };
};
