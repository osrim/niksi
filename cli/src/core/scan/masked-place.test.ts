import { expect, test } from "bun:test";
import { maskedPlaces } from "./masked-place.ts";
import { maskText } from "./redact.ts";
import { DB_PASSWORD, GITHUB_TOKEN, keyBlock, noise } from "./test-secrets.ts";

// What stands in the masked text at the place of the one character `mark`.
const at = (text: string, mark = "§"): string | undefined => {
  const masked = maskText(text);
  const place = maskedPlaces(text, masked)(text.indexOf(mark));
  return place === undefined ? undefined : masked.slice(place, place + 3);
};

test.each([
  ["a text without a secret", "one §ab two", "§ab"],
  ["a word after a masked one", `${GITHUB_TOKEN} go §ab`, "§ab"],
  ["a line after a masked one", `${GITHUB_TOKEN} x\nand §ab`, "§ab"],
  ["the same word, before the mask", `§ab://u:${DB_PASSWORD}@h.dev`, "§ab"],
  ["the same word, after the mask", `https://u:${DB_PASSWORD}@h.dev/§ab`, "§ab"],
  ["a line below a masked key", `${keyBlock([noise("place", 80)])}then §ab`, "§ab"],
])("a character keeps its place in %s", (_, text, shown) => {
  expect(at(text)).toBe(shown);
});

test.each([
  ["inside a mask", `X-Api-Key: abc§def`],
  ["between two masks of one word", `https://u:${DB_PASSWORD}@h.dev/§ab?token=${DB_PASSWORD}`],
  ["on a line of a key", keyBlock([`${noise("place", 80)} §ab`])],
])("a character %s has no sure place", (_, text) => {
  expect(at(text)).toBeUndefined();
});

test("a space has no place in a masked text, and other lines than the masked text has give none", () => {
  expect(maskedPlaces("a b", "* b")(1)).toBeUndefined();
  expect(maskedPlaces("a\nb", "a b")(2)).toBeUndefined();
});
