import { expect, test } from "bun:test";
import { invisibleCharacters } from "./invisible.ts";
import { quarterSlowdown } from "../../test-timing.ts";

test("a character within two lines of a prompt-injection match is critical", () => {
  const text = "line one \u{200B}\nline two\nline three\nline four\n";
  expect(invisibleCharacters(text, [{ line: 3 }])?.severity).toBe("critical");
  expect(invisibleCharacters(text, [{ line: 4 }])?.severity).toBe("warn");
});

test("the strongest character leads the detail and sets the line", () => {
  expect(
    invisibleCharacters("soft\u{AD}hyphen\nthen \u{200B}\nand a\u{202E}b\n", []),
  ).toMatchObject({
    severity: "critical",
    line: 3,
    detail: "3 invisible characters: U+202E (bidi control), U+200B, U+00AD (soft hyphen)",
  });
});

test("a control character in a tag run shows as an escape", () => {
  expect(invisibleCharacters("a\u{E0068}\u{E0001}\u{E0069}b", [])?.detail).toBe(
    '3 invisible characters: U+E0068…U+E0069 (tags decode to "h\\x01i")',
  );
});

test("a tag run outside a flag decodes, even after a black flag without a cancel tag", () => {
  const run = [..."hi"].map((ch) => String.fromCodePoint(0xe0000 + ch.codePointAt(0)!)).join("");
  expect(invisibleCharacters(`\u{1F3F4}${run}`, [])?.detail).toBe(
    '2 invisible characters: U+E0068…U+E0069 (tags decode to "hi")',
  );
});

test("many invisible characters on one line are read in linear time", () => {
  const { ratio, rounds } = quarterSlowdown(
    (count) => invisibleCharacters("a\u{202E} some text ".repeat(count), []),
    40_000,
  );
  expect(ratio, rounds).toBeLessThan(2.5);
});
