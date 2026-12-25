import { expect, test } from "bun:test";
import { MODE_EXEC, MODE_FILE, MODE_SYMLINK, type SkillFile } from "../skill/files.ts";
import { diffFiles, noDiff } from "./files-diff.ts";

const file = (path: string, content: string | Buffer, mode = MODE_FILE): SkillFile => ({
  path,
  content: Buffer.from(content),
  mode,
});

test("two sets of files compare by their paths in the skill", async () => {
  const { stat, patch, files } = await diffFiles(
    [file("SKILL.md", "one\n"), file("old.txt", "a\nb\nc\n"), file("run.sh", "x\n")],
    [file("SKILL.md", "two\n"), file("new.txt", "a\nb\nc\n"), file("run.sh", "x\n", MODE_EXEC)],
  );

  expect(stat).toStartWith(" SKILL.md           | 2 +-\n");
  expect(patch).toStartWith("diff --git a/SKILL.md b/SKILL.md\n");
  expect(patch).toContain("\n-one\n+two\n");
  expect(patch).toContain("rename from old.txt\nrename to new.txt\n");
  expect(files.map(({ path }) => path)).toEqual(["SKILL.md", "new.txt", "run.sh"]);
  expect(patch).toContain("old mode 100644\nnew mode 100755\n");
});

test("odd names, links, binary files, and ignore rules compare as they are", async () => {
  const names = ['quote".md', "back\\slash.md", "line\nbreak.md", " lead.md", "node.log"];
  const { patch } = await diffFiles(
    [file(".gitignore", "*.log\n"), file("image.bin", Buffer.from([0, 1, 2]))],
    [
      file(".gitignore", "*.log\n"),
      file("image.bin", Buffer.from([0, 1, 3])),
      file("link", "SKILL.md", MODE_SYMLINK),
      ...names.map((name) => file(name, "text\r\n")),
    ],
  );

  expect(patch).toContain("Binary files a/image.bin and b/image.bin differ");
  expect(patch).toContain("new file mode 120000");
  for (const name of [
    String.raw`"b/quote\".md"`,
    String.raw`"b/back\\slash.md"`,
    String.raw`"b/line\nbreak.md"`,
    "b/ lead.md",
    "b/node.log",
  ]) {
    expect(patch).toContain(`+++ ${name}`);
  }
  expect(patch.match(/^\+text\r$/gmu)).toHaveLength(names.length);
});

test("the same files have no diff", async () => {
  const files = [file("SKILL.md", "one\n")];
  expect(await diffFiles(files, files)).toEqual({ stat: "", patch: "", files: [] });
});

test("files that Git refuses give the reason in place of the diff", async () => {
  const { stat, patch, files } = await diffFiles([], [file("a/../b.md", "x\n")]);
  expect(stat).toMatch(/^\(git diff failed: .+; showing no diff\)$/u);
  expect({ patch, files }).toEqual({ patch: "", files: [] });
});

test("a reason for no diff shows no secret", () => {
  expect(noDiff("cannot read https://u:hunter2@h.dev").stat).toBe(
    "(cannot read https://u:********@h.dev; showing no diff)",
  );
});
