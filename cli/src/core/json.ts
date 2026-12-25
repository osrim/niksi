const HIDDEN = /(?!\n)[\p{Cc}\p{Cf}\u2028\u2029]/gu;

const unicodeEscape = (char: string): string =>
  char
    .split("")
    .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
    .join("");

// JSON.stringify leaves DEL, C1 controls, and bidi overrides raw. Escaped, they parse to the same
// text and can't act on a terminal that shows the JSON.
export const toJson = (value: unknown): string =>
  JSON.stringify(value, null, 2).replace(HIDDEN, unicodeEscape);
