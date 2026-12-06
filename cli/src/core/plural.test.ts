import { expect, test } from "bun:test";
import { Glob } from "bun";
import { join } from "node:path";
import { plural } from "./plural.ts";

test.each([
  [1, "skill", undefined, "1 skill"],
  [2, "skill", undefined, "2 skills"],
  [0, "skill", undefined, "0 skills"],
  [1, "store entry", "store entries", "1 store entry"],
  [3, "store entry", "store entries", "3 store entries"],
])("plural(%d, %p) reads %p", (count, word, many, expected) => {
  expect(plural(count, word, many)).toBe(expected);
});

// A word followed by "(s)" in prose, not a call such as `endWord(s);` or a parameter list.
const COUNT_SUFFIX = /[a-z]\((?:s|es|ies)\)(?![\w;]|\s*=>|\.\w)/iu;

test("no output string spells a count with (s)", async () => {
  const src = join(import.meta.dir, "..");
  const offenders: string[] = [];
  for await (const path of new Glob("**/*.ts").scan(src)) {
    if (path.endsWith(".test.ts") || /(^|\/)test-[^/]*\.ts$/u.test(path)) continue;
    const lines = (await Bun.file(join(src, path)).text()).split("\n");
    for (const [index, line] of lines.entries()) {
      if (COUNT_SUFFIX.test(line)) offenders.push(`${path}:${index + 1}: ${line.trim()}`);
    }
  }
  expect(offenders).toEqual([]);
});
