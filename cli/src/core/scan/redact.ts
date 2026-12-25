import { maskSecrets } from "./secret-patterns.ts";

const MASK = "********";

const SECRET_QUERY_KEY = /^(.*token|.*key|.*secret|sig|signature|password|pass|auth)$/iu;

export const redact = (detail: string): string =>
  maskSecrets(detail, MASK)
    .replace(/(\b[a-z][\w+.-]*:\/\/[^\s/?#@:]*:)[^\s/?#@]+@/giu, `$1${MASK}@`)
    .replace(/([?&])([^\s=&#]+)=([^\s&#]+)/gu, (all, sep: string, key: string) =>
      SECRET_QUERY_KEY.test(key) ? `${sep}${key}=${MASK}` : all,
    )
    .replace(/\bbot(\d+):[\w-]+/gu, `bot$1:${MASK}`);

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

const redactWindow = (window: string, whole: boolean): string =>
  whole ? redact(window) : redact(window).replace(CUT_URL_CREDENTIAL, `$1${MASK}`);

const oneLine = (text: string): string =>
  text.replaceAll(/\s+/gu, " ").replaceAll(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/gu, "\u{FFFD}");

const sharedLength = (a: string, b: string): number => {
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
const maskedWindow = (flat: string, start: number, max: number, matchAt: number) => {
  const wordStart = flat.lastIndexOf(" ", start - 1) + 1;
  const end = unmaskableEnd(flat, start, wordStart, matchAt);
  const hides = end !== undefined && end > start;
  const source = hides ? `${flat.slice(0, start)}${MASK}${flat.slice(end)}` : flat;
  const reach = end === undefined ? wordStart - LABEL_LENGTH : start;
  const low = Math.max(0, Math.min(start - WINDOW_MARGIN, reach));
  const window = source.slice(low, start + max + WINDOW_MARGIN);
  const whole = low + window.length === source.length;
  const masked = redactWindow(window, whole);
  // Only text of the masked window is shown, so a secret cut by `start` stays masked. The two
  // redactions part where a masked token crosses `start`, and the excerpt starts there.
  const cut = sharedLength(masked, redact(source.slice(low, start)));
  const shown = masked.slice(cut).replace(/^[\uDC00-\uDFFF]/u, "");
  return { shown, whole };
};

// Quoted file text stays on one line and cannot move the cursor or reorder what follows.
// Secrets are masked in a bounded window around the cut, so a long text still scans in linear time.
export const excerpt = (text: string, max: number, matchAt = 0): string => {
  const flat = oneLine(text.trim());
  const centre = oneLine(text.slice(0, matchAt).trimStart()).length;
  const start = Math.max(0, Math.min(centre - Math.floor(max / 2), flat.length - max));
  const { shown, whole } = maskedWindow(flat, start, max, centre);
  const lead = start > 0 ? "…" : "";
  if (whole && shown.length <= max) return `${lead}${shown}`;
  return `${lead}${shown.slice(0, max).replace(/[\uD800-\uDBFF]$/u, "")}…`;
};

// One line of a file, cut to `max` characters after masking. `previous` is the line before it, which
// can hold the label of a credential. A tab joins the two, since every label may end in one.
export const redactLine = (line: string, previous: string, max: number): string => {
  // Without its dashes, a key header does not mask a line that `maskKeyBodies` left as it is.
  const label = previous.slice(-LABEL_LENGTH).replaceAll(/\s/gu, " ").replace(/-+$/u, "");
  const window = line.slice(0, max + WINDOW_MARGIN);
  const whole = window.length === line.length;
  const joined = redactWindow(`${label}\t${window}`, whole);
  const masked = joined.slice(joined.indexOf("\t") + 1);
  if (whole && masked.length <= max) return masked;
  return `${masked.slice(0, max).replace(/[\uD800-\uDBFF]$/u, "")}…`;
};

const KEY_BEGIN = /-----BEGIN [ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----/u;
const KEY_END = /-----END [ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----/u;
const KEY_RUN = /[A-Za-z0-9+/=]{16,}/gu;
const LONE_KEY_RUN = /^[^\w+/=]*[\w+/=]+(?:\\[nr])*[^\w+/=]*$/u;

// The last lines of a key body can be short: the rest of the data, then a checksum.
const SHORT_KEY_LINES = 2;

// A private key spans lines. Only runs that can be key data are masked, so a header without an end
// cannot hide the prose after it.
export const maskKeyBodies = (lines: string[]): string[] => {
  const masked = [...lines];
  let begin = -1;
  for (const [index, line] of lines.entries()) {
    if (begin !== -1) {
      if (KEY_END.test(line)) {
        for (let i = Math.max(begin + 1, index - SHORT_KEY_LINES); i < index; i++) {
          if (LONE_KEY_RUN.test(masked[i]!)) masked[i] = MASK;
        }
        begin = -1;
      } else masked[index] = line.replaceAll(KEY_RUN, MASK);
    }
    const header = KEY_BEGIN.exec(line);
    if (header && !KEY_END.test(line.slice(header.index))) begin = index;
  }
  return masked;
};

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

export const matchDetail = (text: string, count: number): string =>
  [excerpt(text, DETAIL_LENGTH), ...countMark(count)].join(" ");
