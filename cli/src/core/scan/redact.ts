import { maskExfilPaths } from "./exfil-host.ts";
import { KEY_BODY_LENGTH, maskHeaderValues, maskKeyBlocks, maskTokens } from "./secret-patterns.ts";

export const MASK = "********";

// Each pattern reads a long run once: a URL starts at its "://", and a query key stops at "?". Only a
// secret key takes its value, so an ordinary one cannot take the URL after it.
const URL_PASSWORD = /(:\/\/[^\s/?#@:]*:)[^\s/?#@]+@/gu;
const SECRET_QUERY_VALUE =
  /([?&](?:[^\s=&#?]*(?:token|key|secret)|sig|signature|password|pass|auth)=)[^\s&#]+/giu;

const maskValues = (text: string): string =>
  maskHeaderValues(text, MASK)
    .replace(URL_PASSWORD, `$1${MASK}@`)
    .replace(SECRET_QUERY_VALUE, `$1${MASK}`)
    .replace(/\bbot(\d+):[\w-]+/gu, `bot$1:${MASK}`);

// Tokens go first, because a key block ends at the first "-" and a token can hold one. Values go
// last, because a value can run into a key header and hide it.
export const redact = (detail: string): string =>
  maskValues(maskKeyBlocks(maskTokens(detail), MASK));

export type Mask = (text: string) => string;

// What a finding shows goes through this, before it is cut and once more when it is finished.
export const maskShown: Mask = (text) => maskExfilPaths(redact(text), MASK);

// The window holds the longest token a rule masks, a 1019-character PyPI token, past the cut.
const WINDOW_MARGIN = 1024;

// The longest label before a credential that a space ends, such as "Authorization: Bearer ".
const LABEL_LENGTH = 64;

// A longer word running into the excerpt is masked up to the match, so masking still reads a bounded
// window.
const WORD_LIMIT = 4096;

const KEY_HEADER = /-----BEGIN [ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----$/u;

// A cut URL credential has lost the "@" that redact needs to find it.
const CUT_URL_CREDENTIAL = /(\b[a-z][\w+.-]*:\/\/[^\s/?#@:]*:)[^\s/?#@]+$/iu;

const redactWindow = (window: string, whole: boolean, mask: Mask): string =>
  whole ? mask(window) : mask(window).replace(CUT_URL_CREDENTIAL, `$1${MASK}`);

const oneLine = (text: string): string =>
  text.replaceAll(/\s+/gu, " ").replaceAll(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/gu, "\u{FFFD}");

export const sharedLength = (a: string, b: string): number => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
};

const endOf = (flat: string, at: number, stop: string): number => {
  const end = flat.indexOf(stop, at);
  return end === -1 ? flat.length : end;
};

// A private key body, or a word too long to mask whole, runs from before `start` up to the end returned.
const unmaskableEnd = (
  flat: string,
  start: number,
  wordStart: number,
  matchAt: number,
): number | undefined => {
  const keyStart = flat.lastIndexOf("-", start - 1) + 1;
  if (keyStart > 0 && KEY_HEADER.test(flat.slice(Math.max(0, keyStart - 160), keyStart))) {
    return endOf(flat, start, "-");
  }
  return start - wordStart > WORD_LIMIT ? Math.min(endOf(flat, start, " "), matchAt) : undefined;
};

// The masked window reaches back past the word the cut lands in, so the label of a credential in it
// is masked along with the credential, whatever its length.
const maskedWindow = (flat: string, start: number, max: number, matchAt: number, mask: Mask) => {
  const wordStart = flat.lastIndexOf(" ", start - 1) + 1;
  const end = unmaskableEnd(flat, start, wordStart, matchAt);
  const hides = end !== undefined && end > start;
  const source = hides ? `${flat.slice(0, start)}${MASK}${flat.slice(end)}` : flat;
  const reach = end === undefined ? wordStart - LABEL_LENGTH : start;
  const low = Math.max(0, Math.min(start - WINDOW_MARGIN, reach));
  const window = source.slice(low, start + max + WINDOW_MARGIN);
  const whole = low + window.length === source.length;
  const masked = redactWindow(window, whole, mask);
  // Only text of the masked window is shown, so a secret cut by `start` stays masked. The two
  // redactions part where a masked token crosses `start`, and the excerpt starts there.
  const cut = sharedLength(masked, mask(source.slice(low, start)));
  const shown = masked.slice(cut).replace(/^[\uDC00-\uDFFF]/u, "");
  return { shown, whole };
};

// Quoted file text stays on one line and cannot move the cursor or reorder what follows.
// Secrets are masked in a bounded window around the cut, so a long text still scans in linear time.
export const excerpt = (text: string, max: number, matchAt = 0, mask = maskShown): string => {
  const flat = oneLine(text.trim());
  const centre = oneLine(text.slice(0, matchAt).trimStart()).length;
  const start = Math.max(0, Math.min(centre - Math.floor(max / 2), flat.length - max));
  const { shown, whole } = maskedWindow(flat, start, max, centre, mask);
  const lead = start > 0 ? "…" : "";
  if (whole && shown.length <= max) return `${lead}${shown}`;
  return `${lead}${shown.slice(0, max).replace(/[\uD800-\uDBFF]$/u, "")}…`;
};

// From `start` up to `end` in a shown text.
export interface Span {
  start: number;
  end: number;
}

export interface Excerpt {
  text: string;
  phrase?: Span;
}

// With these on each side, a short phrase, its file, and its line fit one row of 80 columns.
const PHRASE_CONTEXT = 18;

const WORD_END = /[\p{L}\p{N}\p{M}_]$/u;
const WORD_START = /^[\p{L}\p{N}\p{M}_]/u;

const splitsWord = (before: string, after: string): boolean =>
  WORD_END.test(before) && WORD_START.test(after);

// Whole words of what stands before the phrase, and of what stands after it. A run without a space
// is cut anywhere.
const headOf = (before: string, from: number): string => {
  const head = before.slice(from);
  if (from === 0) return head;
  const whole = /\S$/u.test(before.slice(0, from)) ? head.replace(/^\S+\s/u, "") : head;
  return `…${whole.replace(/^[\s…\uDC00-\uDFFF]+/u, "")}`;
};

const tailOf = (after: string, room: number): string => {
  if (after.length <= room) return after;
  const tail = after.slice(0, room);
  const whole = splitsWord(tail, after.slice(room)) ? tail.replace(/\s\S*$/u, "") : tail;
  return `${whole.trimEnd().replace(/[\uD800-\uDBFF]$/u, "")}…`;
};

// The words around the phrase of `length` characters at `at`, in a text that is already masked, and
// where the phrase is in them. A text that still holds something to mask shows without a mark.
export const excerptPhrase = (text: string, at: number, length: number): Excerpt => {
  const before = oneLine(text.slice(0, at).trimStart());
  const whole = oneLine(text.slice(at, at + length));
  const phrase = whole.slice(0, DETAIL_LENGTH).replace(/[\uD800-\uDBFF]$/u, "");
  const after = whole.slice(phrase.length) + oneLine(text.slice(at + length).trimEnd());
  const max = Math.min(phrase.length + 2 * PHRASE_CONTEXT, DETAIL_LENGTH);
  const spare = Math.max(0, Math.floor((max - phrase.length) / 2));
  const flat = `${before}${phrase}${after}`;
  const from = Math.max(0, Math.min(before.length - spare, flat.length - max));
  const { shown } = maskedWindow(flat, from, max, before.length, maskShown);
  if (!shown.startsWith(flat.slice(from, from + max)))
    return { text: excerpt(text, DETAIL_LENGTH, at) };
  const head = headOf(before, Math.min(from, before.length));
  const room = Math.max(0, max - (before.length - from) - phrase.length);
  return {
    text: `${head}${phrase}${tailOf(after, room)}`,
    phrase: { start: head.length, end: head.length + phrase.length },
  };
};

// The label of a delimiter cannot hold the next delimiter, or two of them would read as one.
const KEY_MARK = /-----(BEGIN|END) (?:(?!-----)[ A-Z0-9_-]){0,100}PRIVATE KEY(?: BLOCK)?-----/gu;
const LONG_RUN = /[A-Za-z0-9+/=]{16,}/gu;

// Where a part of a text stands: in a key with an END line, after a BEGIN line alone, or outside.
type Place = "key" | "open" | "outside";

const mapParts = (text: string, change: (part: string, place: Place) => string): string => {
  const marks = [...text.matchAll(KEY_MARK)];
  let changed = change(text.slice(0, marks[0]?.index), "outside");
  for (const [index, mark] of marks.entries()) {
    const next = marks[index + 1];
    const part = text.slice(mark.index + mark[0].length, next?.index);
    const inKey = next?.[1] === "END" ? "key" : "open";
    changed += change(mark[0], "outside") + change(part, mark[1] === "END" ? "outside" : inKey);
  }
  return changed;
};

// Data split at random places can read as words, so a body as long as the scan needs for a key hides
// every line. A shorter one is no key, and shows what it says.
const maskWholeKeys = (text: string): string =>
  mapParts(text, (part, place) =>
    place === "key" && part.replaceAll(/\s/gu, "").length >= KEY_BODY_LENGTH
      ? part.replaceAll(/[^\s][^\n]*/gu, (line) =>
          /[\w+/=]/u.test(line) ? MASK + line.slice(line.trimEnd().length) : line,
        )
      : part,
  );

// The start of a key that is cut off. A path of 16 characters rarely has letters of both cases.
const maskLongRuns = (part: string): string =>
  part.replaceAll(LONG_RUN, (run) => (/[a-z]/u.test(run) && /[A-Z]/u.test(run) ? MASK : run));

const GAP = /\s+/gu;

// A whole file with its secrets masked. Findings read a secret and its label on one line, so this
// does too, then puts the line breaks back: every line keeps its number. Each part between key
// delimiters is masked alone, so a value cannot run into one. A long run goes last, because it can
// hold the label of a value.
export const maskText = (text: string): string => {
  const open = maskWholeKeys(text);
  const gaps = open.match(GAP) ?? [];
  return mapParts(open.replaceAll(GAP, " "), (part, place) => {
    const masked = maskValues(maskTokens(part));
    return place === "outside" ? masked : maskLongRuns(masked);
  })
    .split(" ")
    .map((part, index) => part + (gaps[index] ?? ""))
    .join("");
};

// A rule can need the token to end the text, so a name is also read without its extensions.
const maskName = (name: string): string => {
  const masked = redact(name);
  const dot = masked.lastIndexOf(".");
  return dot <= 0 ? masked : `${maskName(masked.slice(0, dot))}${masked.slice(dot)}`;
};

export const maskPath = (path: string): string => redact(path).split("/").map(maskName).join("/");

// The place of a finding, as every output names it.
export const shownPlace = ({
  file,
  line,
}: {
  file?: string | undefined;
  line?: number | undefined;
}): string => (file ? `${maskPath(file)}${line ? `:${line}` : ""}` : "");

export const DETAIL_LENGTH = 160;

// Room past an excerpt for the marks a rule appends, such as "(in a warning) (12 matches)".
const DETAIL_LIMIT = DETAIL_LENGTH + 40;

// A rule that quotes text without knowing where its match is keeps the start and the end.
export const capDetail = (detail: string): string => {
  if (detail.length <= DETAIL_LIMIT) return detail;
  const half = DETAIL_LIMIT / 2;
  const head = detail.slice(0, half).replace(/[\uD800-\uDBFF]$/u, "");
  const tail = detail.slice(-half).replace(/^[\uDC00-\uDFFF]/u, "");
  return `${head}…${tail}`;
};

export const countMark = (count: number): string[] => (count > 1 ? [`(${count} matches)`] : []);

// A detail in two wordings: the one to show, and with only the secrets of `redact` masked the one that
// tells two findings apart, so masking a webhook never turns two into one.
export interface Worded {
  detail: string;
  key: () => string;
}

export const worded = (word: (mask: Mask) => string): Worded => ({
  detail: word(maskShown),
  key: () => word(redact),
});

export const matchDetail = (text: string, count: number): Worded =>
  worded((mask) => [excerpt(text, DETAIL_LENGTH, 0, mask), ...countMark(count)].join(" "));
