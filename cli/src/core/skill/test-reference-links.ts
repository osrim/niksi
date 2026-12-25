// Reference links to targets of falling lengths, and the definitions they use. Together they add
// up to far more URL text than markdown-it expands by default, down to the last character.
const LENGTHS = Array.from({ length: 13 }, (_, i) => 2 ** (12 - i));
const LINKS_EACH = 30;

export const MANY_REFERENCE_LINKS = LENGTHS.length * LINKS_EACH;

// Links that share one long target, and as much text with a short target, on the linear path.
export const linksToOneTarget = (count: number): { long: string; short: string } => {
  const links = `${"[acme.dev][r]\n".repeat(count)}\n[r]: https://evil.dev/`;
  const tail = "a".repeat(count * 10);
  return { long: `${links}${tail}\n`, short: `${links}\n\n${tail}\n` };
};

export const afterManyReferenceLinks = (paragraph: string): string =>
  [
    ...LENGTHS.map((length) => `[x][${length}]\n`.repeat(LINKS_EACH)),
    `${paragraph}\n`,
    ...LENGTHS.map((length) => `[${length}]: ${"a".repeat(length)}`),
  ].join("\n");
