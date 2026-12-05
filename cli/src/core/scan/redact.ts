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

// A cut URL credential has lost the "@" that redact needs to find it.
const CUT_URL_CREDENTIAL = /(\b[a-z][\w+.-]*:\/\/[^\s/?#@:]*:)[^\s/?#@]+$/iu;

const flatten = (text: string): string =>
  text
    .trim()
    .replaceAll(/\s+/gu, " ")
    .replaceAll(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/gu, "\u{FFFD}");

// Quoted file text stays on one line and cannot move the cursor or reorder what follows.
// Secrets are masked in a bounded window around the cut, so a long text still scans in linear time.
export const excerpt = (text: string, max: number, matchAt = 0): string => {
  const flat = flatten(text);
  const centre = text.slice(0, matchAt).trimStart().replaceAll(/\s+/gu, " ").length;
  const start = Math.max(0, Math.min(centre - Math.floor(max / 2), flat.length - max));
  const low = Math.max(0, start - WINDOW_MARGIN);
  const window = flat.slice(low, start + max + WINDOW_MARGIN);
  const masked = redact(window);
  // Only text of the masked window is shown, so a secret cut by `start` stays masked.
  const cut = Math.min(redact(flat.slice(low, start)).length, masked.length);
  const shown = masked.slice(cut);
  const lead = start > 0 ? "…" : "";
  if (low + window.length === flat.length && shown.length <= max) return `${lead}${shown}`;
  return `${lead}${shown.slice(0, max).replace(CUT_URL_CREDENTIAL, `$1${MASK}`)}…`;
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

export const matchDetail = (text: string, quiet: boolean, count: number): string =>
  [
    excerpt(text, DETAIL_LENGTH),
    ...(quiet ? ["(in a warning)"] : []),
    ...(count > 1 ? [`(${count} matches)`] : []),
  ].join(" ");
