import { expect, test } from "bun:test";
import { slowdown } from "../../test-timing.ts";
import { markdownParser } from "./markdown-parser.ts";
import { afterManyReferenceLinks, MANY_REFERENCE_LINKS } from "./test-reference-links.ts";

test.each([{ html: false }, { html: true }])(
  "every reference link is read, however long the targets before it, with %p",
  (options) => {
    const text = afterManyReferenceLinks("[x][last]\n\n[last]: https://b.com");
    const hrefs = markdownParser(options)
      .parse(text, {})
      .flatMap(({ children }) => children ?? [])
      .filter(({ type }) => type === "link_open")
      .map((link) => link.attrGet("href"));
    expect(hrefs).toHaveLength(MANY_REFERENCE_LINKS + 1);
    expect(hrefs.at(-1)).toBe("https://b.com");
  },
);

const unclosedTags = (space: string) => `x <a${` b${space}=${space}c`.repeat(16)}\n\n`.repeat(500);

test("unclosed tags with non-breaking spaces around each = are read in linear time", () => {
  const parser = markdownParser({ html: true });
  const { ratio, rounds } = slowdown(
    () => parser.parse(unclosedTags("\u00A0"), {}),
    () => parser.parse(unclosedTags("_"), {}),
  );
  expect(ratio, rounds).toBeLessThan(3);
});
