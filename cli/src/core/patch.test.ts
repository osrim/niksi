import { expect, test } from "bun:test";
import { partsSlowdown } from "../test-timing.ts";
import { type FilePatch, readPatch } from "./patch.ts";
import {
  BEARER,
  ends,
  GITHUB_TOKEN,
  githubToken,
  KEY_BODY,
  keyBlock,
  leaks,
  seeded,
  splitAtRandom,
} from "./scan/test-secrets.ts";
import { MODE_EXEC, MODE_FILE, MODE_SYMLINK, type SkillFile } from "./skill/files.ts";
import { diffFiles } from "./source/files-diff.ts";

const file = (path: string, content: string | Buffer, mode = MODE_FILE): SkillFile => ({
  path,
  content: Buffer.from(content),
  mode,
});

const read = async (before: SkillFile[], after: SkillFile[]): Promise<FilePatch[]> =>
  (await diffFiles(before, after)).files;

const shown = ({ hunks }: FilePatch): string[] =>
  hunks.flatMap(({ lines }) => lines.map(({ sign, text }) => sign + text));

test("lines that look like Git's own lines stay lines of the file", async () => {
  const [first, second, ...rest] = await read(
    [file("a.md", "-- a/x\n@@ -1 +1 @@\nsame\n"), file("b.md", "one")],
    [file("a.md", "++ b/x\ndiff --git a/evil b/evil\nsame\n"), file("b.md", "two\n")],
  );

  expect(rest).toEqual([]);
  expect(first!.path).toBe("a.md");
  expect(shown(first!)).toEqual([
    "--- a/x",
    "-@@ -1 +1 @@",
    "+++ b/x",
    "+diff --git a/evil b/evil",
    " same",
  ]);
  expect(second!.path).toBe("b.md");
  expect(shown(second!)).toEqual(["-one", "\\ No newline at end of file", "+two"]);
});

test("each file says what changed besides its lines", async () => {
  const text = "a\nb\nc\n";
  const patch = await read(
    [
      file("gone.md", "x\n"),
      file("image.bin", Buffer.from([0, 1])),
      file("old name.md", text),
      file("run.sh", "x\n"),
    ],
    [
      file("image.bin", Buffer.from([0, 2])),
      file("link", "SKILL.md", MODE_SYMLINK),
      file("new é.md", text),
      file("run.sh", "x\n", MODE_EXEC),
      file('tab\t".md', "y\n"),
    ],
  );

  expect(Object.fromEntries(patch.map(({ path, notes }) => [path, notes]))).toEqual({
    "gone.md": ["deleted"],
    "image.bin": ["binary file"],
    link: ["new symlink"],
    "new é.md": ["renamed from old name.md"],
    "run.sh": ["now executable"],
    'tab\t".md': ["new file"],
  });
});

test("the line that Git quotes after a range is left out", () => {
  const [change] = readPatch(
    `diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -9 +9 @@ ${GITHUB_TOKEN}\n-a\n+b\n`,
    [],
    [],
  );
  expect(change!.hunks[0]!.range).toBe("@@ -9 +9 @@");
});

test.each([
  ["added", "", keyBlock([KEY_BODY, "c2hvcnQ="])],
  ["removed", keyBlock([KEY_BODY, "c2hvcnQ="]), ""],
])("a private key that is %s is masked, whatever its sign", async (_, before, after) => {
  const [change] = await read([file("k", `a\n${before}`)], [file("k", `a\n${after}`)]);

  const lines = shown(change!);
  expect(lines.filter((line) => line.endsWith("********"))).toHaveLength(2);
  expect(leaks(KEY_BODY, lines.join("\n"))).toEqual([]);
  expect(lines.join("\n")).not.toContain("c2hvcnQ");
});

test("a key body stays masked when the diff shows neither its first nor its last line", async () => {
  const body = Array.from({ length: 21 }, (_, i) => `${KEY_BODY.slice(i)}${KEY_BODY.slice(0, i)}`);
  const edited = body.with(10, KEY_BODY.toLowerCase());
  const [change] = await read([file("k", keyBlock(body))], [file("k", keyBlock(edited))]);

  const lines = shown(change!);
  expect(lines.join("\n")).not.toContain("PRIVATE KEY");
  expect(new Set(lines)).toEqual(new Set([" ********", "-********", "+********"]));
});

const keyFiles = (bodies: string[]): SkillFile[] =>
  bodies.map((body, i) => file(`k${i}`, keyBlock([body])));

test("both sides of a changed key are masked, however its data is split", async () => {
  const next = seeded(143);
  const lead = `${KEY_BODY.slice(0, 3)}\n`;
  const words = `${KEY_BODY.slice(3, 6)} ${KEY_BODY.slice(6, 9)} ${KEY_BODY.slice(9)}`;
  const splits = [
    `${lead}${words}`,
    ...Array.from({ length: 99 }, () => splitAtRandom(KEY_BODY, next)),
  ];
  const patch = [
    ...(await read(keyFiles(splits), keyFiles(splits.toReversed()))),
    ...(await read([], keyFiles(splits))),
    ...(await read(keyFiles(splits), [])),
  ];

  expect(patch.length).toBeGreaterThan(290);
  const lines = patch.flatMap(({ hunks }) => hunks.flatMap((hunk) => hunk.lines));
  const shows = /^\s*(?:\*{8}\s*|-----.*-----)?$/u;
  expect(lines.filter(({ sign, text }) => sign !== "\\" && !shows.test(text)).length).toBe(0);
});

test("a changed secret shows as a changed line without its value", async () => {
  const [before, after] = [githubToken("before"), githubToken("after")];
  const [change] = await read([file("a", `k: ${before}\n`)], [file("a", `k: ${after}\n`)]);

  expect(shown(change!)).toEqual([`-k: ${ends(before)}`, `+k: ${ends(after)}`]);
});

test.each([
  ["lost", "Authorization: Bearer\n", "Name:\n"],
  ["got", "Name:\n", "Authorization: Bearer\n"],
])("an unchanged line that %s its label stays masked", async (_, before, after) => {
  const [change] = await read(
    [file("a", `${before}  ${BEARER}\n`)],
    [file("a", `${after}  ${BEARER}\n`)],
  );

  expect(shown(change!).at(-1)).toBe("   ********");
});

test("a line that is not in the files is masked", () => {
  const patch = `diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n same\n-old\n+new\n`;
  expect(shown(readPatch(patch, [], [])[0]!)).toEqual([" ********", "-********", "+********"]);
});

test("a secret in a file name is masked in the path, the notes, and Git's lines", async () => {
  const [old, current] = [githubToken("old"), githubToken("current")];
  const text = "1\n2\n3\n";
  const patch = await read(
    [file(`${old}.bin`, Buffer.from([0, 1])), file(`z/\t${old}`, text)],
    [file(`${old}.bin`, Buffer.from([0, 2])), file(`z/\t${current}`, text)],
  );

  const all = JSON.stringify(patch);
  expect([...leaks(old, all), ...leaks(current, all)]).toEqual([]);
  expect(patch[0]).toEqual({
    path: `${ends(old)}.bin`,
    from: undefined,
    notes: ["binary file"],
    header: [
      `diff --git a/${ends(old)}.bin b/${ends(old)}.bin`,
      expect.stringMatching(/^index /u),
      `Binary files a/${ends(old)}.bin and b/${ends(old)}.bin differ`,
    ],
    hunks: [],
    bytes: [2, 2],
  });
  expect(patch[1]!.notes).toEqual([`renamed from z/\t${ends(old)}`]);
  expect(patch[1]!.header).toContain(String.raw`rename to "z/\t${ends(current)}"`);
});

test("a secret under its label is masked when a line of the other side is between them", async () => {
  const value = "0a1b2c3d4e5f6789".repeat(4);
  const [change] = await read(
    [file("a.yml", `discord_token:\n  none\n`)],
    [file("a.yml", `discord_token:\n  ${value}\n`)],
  );

  expect(shown(change!)).toEqual([" discord_token:", "-  none", "+  0a1b…6789"]);
});

const numberedLines = (name: number): string =>
  Array.from({ length: 12 }, (_, i) => `file ${name} line ${i}\n`).join("");

test("both names of a rename are masked, whatever they share", async () => {
  const renames = Array.from({ length: 64 }, (_, i) => {
    const [a, b] = [githubToken(`shared ${i}`), githubToken(`own ${i}`)];
    const shapes: [string, string][] = [
      [a, `${a}.${b}`],
      [`${a}.${b}`, a],
      [`${b}-${a}`, a],
      [a, `dir/${b}.${a}`],
      [`${a}.x.${b}`, `${a}.y.${b}`],
      [`b?token=${a}`, `b?token=${a}${b}`],
      [`b?token=${a}${b}`, `b?token=${a}`],
      [`\t${a}`, `\t${a}.${b}`],
    ];
    const [old, current] = shapes[i % shapes.length]!;
    return { i, old: `${i}/${old}`, current: `${i}/${current}`, secrets: [a, b] };
  });
  const patch = await read(
    renames.map(({ i, old }) => file(old, numberedLines(i))),
    renames.map(({ i, current }) => file(current, `${numberedLines(i)}more\n`)),
  );

  expect(patch.filter(({ from }) => from !== undefined)).toHaveLength(64);
  const all = JSON.stringify(patch);
  const leaked = renames.filter(({ secrets }) => secrets.some((s) => leaks(s, all).length > 0));
  expect(new Set(leaked.map(({ i }) => i % 8))).toEqual(new Set());
});

test("a patch without a diff has no files", () => {
  expect(readPatch("", [], [])).toEqual([]);
});

const patchOf = (hunks: number): string =>
  `diff --git a/x b/x\n--- a/x\n+++ b/x\n${Array.from(
    { length: hunks },
    (_, i) => `@@ -${i * 10 + 1} +${i * 10 + 1} @@\n-a\n+b\n`,
  ).join("")}`;

test("a large file with many hunks reads in linear time", () => {
  const inputs = new Map(
    [16_000, 1000].map((hunks) => [
      hunks,
      { patch: patchOf(hunks), files: [file("x", "b\n".repeat(hunks * 10))] },
    ]),
  );
  const { ratio, rounds } = partsSlowdown(
    (hunks) => {
      const { patch, files } = inputs.get(hunks)!;
      return readPatch(patch, files, files);
    },
    16_000,
    16,
  );
  expect(ratio, rounds).toBeLessThan(6);
});
