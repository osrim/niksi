import { expect, test } from "bun:test";
import { isTypable, shownWord, untypableLines } from "./skill-word.ts";

test("a selector with a control or format character can't be typed", () => {
  for (const selector of ["A\tB/pdf", "A\nB", "\u202Epdf", "\u001B[2J"]) {
    expect(isTypable(selector)).toBeFalse();
  }
  for (const selector of ["pdf", "A^IB/pdf", "one group/pdf", "é"]) {
    expect(isTypable(selector)).toBeTrue();
  }
});

test("shownWord is the word to paste", () => {
  expect(String(shownWord("one group/pdf"))).toBe("'one group/pdf'");
  expect(String(shownWord("--all"))).toBe("./--all");
});

test("untypableLines names each selector that can't be typed, escaped", () => {
  expect(untypableLines(["pdf", "a b"])).toEqual([]);
  expect(untypableLines(["pdf", "A\tB"]).map(String)).toEqual([
    "1 skill can't be added by name, because its path has a control character:",
    "  A^IB",
  ]);
  expect(untypableLines(["A\tB", "\u202Ex"]).map(String)).toEqual([
    "2 skills can't be added by name, because their paths have control characters:",
    "  A^IB",
    "  <U+202E>x",
  ]);
});
