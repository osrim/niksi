import { expect, test } from "bun:test";
import { nikCommand, shellWord, skillWord } from "./shell-word.ts";

test.each([
  ["pdf", "pdf"],
  ["owner/repo@v1.2.0", "owner/repo@v1.2.0"],
  ["my skill", "'my skill'"],
  ["a;rm -rf ~", "'a;rm -rf ~'"],
  ["it's", `'it'\\''s'`],
  ["=ls", "'=ls'"],
  ["a=b", "a=b"],
  ["$(id)", "'$(id)'"],
])("shellWord(%p) is %p", (word, quoted) => {
  expect(shellWord(word)).toBe(quoted);
});

test.each([
  [["pdf"], ["-p"], "nik update pdf -p"],
  [["--sample"], ["-p"], "nik update -p -- --sample"],
  [["pdf", "-x"], ["-g"], "nik update -g -- pdf -x"],
  [["my skill"], [], "nik update 'my skill'"],
  [[], ["-p"], "nik update -p"],
])("nikCommand(update, %p, %p) is %p", (names, flags, command) => {
  expect(nikCommand("update", names, flags)).toBe(command);
});

test.each([
  ["pdf", "pdf"],
  ["one group/pdf", "'one group/pdf'"],
  ["--all", "./--all"],
  ["-my skill", "'./-my skill'"],
])("skillWord(%p) is %p", (selector, word) => {
  expect(skillWord(selector)).toBe(word);
});
