import { expect, test } from "bun:test";
import { shellWord } from "./shell-word.ts";

test.each([
  ["pdf", "pdf"],
  ["owner/repo@v1.2.0", "owner/repo@v1.2.0"],
  ["my skill", "'my skill'"],
  ["a;rm -rf ~", "'a;rm -rf ~'"],
  ["it's", `'it'\\''s'`],
  ["$(id)", "'$(id)'"],
])("shellWord(%p) is %p", (word, quoted) => {
  expect(shellWord(word)).toBe(quoted);
});
