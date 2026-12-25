import { describe, expect, test } from "bun:test";
import { mergeCopies, runScanners, type Finding } from "../core/scan/index.ts";
import { stored, zip } from "../core/scan/test-archive.ts";
import { GITHUB_TOKEN } from "../core/scan/test-secrets.ts";
import { MODE_EXEC, MODE_FILE, MODE_SYMLINK, type SkillFile } from "../core/skill/files.ts";
import { foldKey } from "./fold.ts";
import { renderFindings } from "./report.ts";

const file = (path: string, content: string | Buffer = "\0", mode = MODE_FILE): SkillFile => ({
  path,
  content: Buffer.from(content as string, "latin1"),
  mode,
});

const scan = (...files: SkillFile[]): Finding[] => runScanners({ name: "x", files });

const render = (findings: Finding[], fold = true): string =>
  String(renderFindings("x", findings, { fold }));

// The rows under a rule that name files, without its advice.
const rows = (findings: Finding[], fold = true): string[] =>
  render(findings, fold)
    .split("\n")
    .filter((line) => /^ {4}(?!Normal |Learn more: )/u.test(line))
    .map((line) => line.trim());

const folded = (count: number, what: string): string =>
  `${count} ${what} (list them with --verbose)`;

const PAIR = [file("data/a.bin"), file("data/b.bin")];
const PAIR_ROW = folded(2, ".bin files in data/");

test("ordinary binary files of a directory share one line, and the count stays", () => {
  const files = Array.from({ length: 54 }, (_, i) => file(`data/font_${i} v1.0@2x+a-b.bin`));
  expect(rows(scan(...files))).toEqual([folded(54, ".bin files in data/")]);
  expect(render(scan(...files))).toContain("\n54 warn findings\n");
  expect(rows(scan(...files), false)).toHaveLength(54);
  expect(rows(scan(file("a.bin"), file("b.bin")))).toEqual([folded(2, ".bin files in ./")]);
});

// One property of an ordinary file changed at a time.
const ELF = "\u007fELF\u0002\u0001\u0001\0";
const FONT = "\0\u0001\0\0\0\u0001\0\0\0\0\0\0glyf\0\0\0\0\0\0\0\u001c\0\0\0\0";
const PNG = "\u0089PNG\r\n\u001a\n\0";
const PE = Buffer.alloc(0x44);
PE.write("MZ", 0, "latin1");
PE.writeUInt32LE(0x40, 0x3c);
PE.write("PE\0\0", 0x40, "latin1");

const CONTENTS: [string, string | Buffer][] = [
  ["an ELF program", ELF],
  ["a Mach-O program", "\u00cf\u00fa\u00ed\u00fe\u0007\0"],
  ["a PE program", PE],
  ["a PNG", PNG],
  ["a JPEG", "\u00ff\u00d8\u00ff\u00e0\0"],
  ["a GIF", "GIF89a\0"],
  ["a WebP", "RIFF\0\0\0\0WEBP"],
  ["a PDF", "%PDF-1.7\0"],
  ["a WOFF", "wOFF\0"],
  ["a WOFF2", "wOF2\0"],
  ["an icon", "\0\0\u0001\0"],
  ["a ZIP", "PK\u0003\u0004\0"],
  ["an OpenType font", FONT],
];
// Every ASCII character that a plain name does not have, and some that look plain or do not show.
const PLAIN = /[\w .@+/-]/u;
const ODD = [
  ...Array.from({ length: 0x80 }, (_, code) => String.fromCharCode(code)).filter(
    (char) => !PLAIN.test(char),
  ),
  ..."\u0085\u00a0\u00ad\u00e9\u0430\u017f\u200b\u200d\u202e\u2028\u2029\u212a\u3164\ufeff\uff0e",
  "\u{1f600}",
  "\u{e0061}",
];
const CHANGES: [string, SkillFile][] = [
  ...CONTENTS.map(([name, content]): [string, SkillFile] => [name, file("data/c.bin", content)]),
  ...[".png", ".ttf", ".woff2", ".pdf", ".7z", ".docx", ".so"].map((ext): [string, SkillFile] => [
    `${ext} for .bin`,
    file(`data/c${ext}`),
  ]),
  ...ODD.map((char): [string, SkillFile] => [
    `U+${char.codePointAt(0)!.toString(16)} in the name`,
    file(`data/c${char}c.bin`),
  ]),
  ["U+202e in the directory", file("da\u202eta/c.bin")],
  ["the executable bit", file("data/c.bin", "\0", MODE_EXEC)],
  ["a symlink", file("data/c.bin", "a.bin", MODE_SYMLINK)],
  ["no extension", file("data/c")],
  ["an extension in capitals", file("data/c.BIN")],
  ["a hidden name", file("data/.c.bin")],
  ["an extension alone", file("data/.bin")],
  ["a space before the name", file("data/ c.bin")],
  ["another directory", file("data/more/c.bin")],
  ["the root", file("c.bin")],
  ["an archive member", file("t.zip", zip(stored("c.bin", "\0")))],
  ["an archive member with a line break", file("t.zip", zip(stored("c\nc.bin", "\0")))],
];

test.each(CHANGES)("%s keeps its own line", (_change, changed) => {
  const alone = rows(scan(changed));
  expect(alone.length).toBeGreaterThan(0);
  const shown = rows(scan(...PAIR, changed)).map((row) => row.replace(/ {2,}/gu, " "));
  expect(shown).toContain(PAIR_ROW);
  for (const row of alone) expect(shown).toContain(row.replace(/ {2,}/gu, " "));
});

test("two files with the same change do not fold either", () => {
  const twins = (path: string, content: string, mode = MODE_FILE) =>
    ["1", "2"].map((n) => file(path.replace("*", n), content, mode));
  for (const files of [
    twins("*.jpg", FONT),
    twins("*.bin", FONT),
    twins("*.bin", ELF),
    twins("*.bin", "\0", MODE_EXEC),
    twins("*.zip", "PK\u0003\u0004\0"),
    [file("t.zip", zip(stored("1.bin", "\0"), stored("2.bin", "\0")))],
  ]) {
    expect(render(scan(...files))).not.toContain("--verbose");
  }
  expect(rows(scan(file("art.jpg", FONT), file("logo.png", FONT)))).toEqual([
    "art.jpg   binary file, not a real .jpg",
    "logo.png  binary file, not a real .png",
  ]);
});

test("a line break in the name of an archive member shows", () => {
  const members = ["b\nbreak.bin", "c.bin", "d.bin"].map((name) => stored(name, "\0"));
  expect(rows(scan(file("t.zip", zip(...members)))).join("\n")).toContain("t.zip!b^Jbreak.bin");
});

const changedBy = (change: Partial<Finding>): string[] => {
  const [found] = scan(file("data/c.bin"));
  return rows([...scan(...PAIR), { ...found!, ...change }]);
};

describe("a finding that is not the ordinary one", () => {
  test.each([
    ["severity", { severity: "critical" }],
    ["severity info", { severity: "info" }],
    ["medium confidence", { confidence: "medium" }],
    ["low confidence", { confidence: "low" }],
    ["accepted", { accepted: true }],
    ["detail", { detail: "binary file (4 matches)" }],
    ["rule", { rule: "archive" }],
    ["explanation", { help: "something else" }],
    ["a remark", { about: { traits: ["a new remark"] } }],
  ] as [string, Partial<Finding>][])("%s", (_name, change) => {
    const shown = changedBy(change);
    expect(shown).toHaveLength(2);
    expect(shown).toContain(PAIR_ROW);
  });

  test("one property at a time takes the key away", () => {
    const [ordinary] = scan(file("data/c.bin"));
    expect(foldKey(ordinary!, 1)).toBeDefined();
    expect(foldKey(ordinary!, 2)).toBeUndefined();
    const { about: _about, ...unknown } = ordinary!;
    expect(foldKey(unknown, 1)).toBeUndefined();
    const changes: Partial<Finding>[] = [
      { rule: "archive" },
      { detail: "binary" },
      { severity: "critical" },
      { severity: "info" },
      { confidence: "medium" },
      { accepted: true },
      { about: { traits: [], member: true } },
      { about: { traits: [], program: "ELF executable" } },
      { about: { traits: [], notReal: ".bin" } },
      { about: { traits: ["executable"] } },
      { file: "data/c" },
      { file: "data/c." },
    ];
    const folding = changes.filter((change) => foldKey({ ...ordinary!, ...change }, 1));
    expect(folding).toEqual([]);
  });

  test("another finding of any severity names the file", () => {
    const [found] = scan(file("data/c.bin"));
    const other: Finding = { ...found!, rule: "frontmatter", severity: "info", detail: "x" };
    expect(rows([...scan(...PAIR), found!, other])).toEqual([
      PAIR_ROW,
      "data/c.bin  binary file",
      "data/c.bin  x",
    ]);
  });
});

test("a file that two copies hold with other content keeps its lines, in either order", () => {
  const [good, fake] = [file("data/c.wav"), file("data/c.wav", PNG)];
  for (const [one, two] of [
    [good, fake],
    [fake, good],
  ] as const) {
    const merged = mergeCopies([scan(...PAIR, one), scan(...PAIR, two)]);
    expect(merged).toHaveLength(3);
    const text = rows(merged).join("\n");
    expect(text).toContain(PAIR_ROW);
    expect(text.match(/not a real \.wav/gu)).toHaveLength(1);
    expect(text).toMatch(/binary file(?:\n|$)/u);
  }
});

test("a whole font copy does not take the remark of a copy that is cut short", () => {
  const whole = Buffer.alloc(52);
  whole.write("wOF2", 0, "latin1");
  whole.writeUInt32BE(whole.length, 8);
  whole.writeUInt16BE(1, 12);
  const [good, cut] = [whole, whole.subarray(0, 16)].map((font) => scan(file("a.woff2", font)));
  for (const copies of [
    [good!, cut!],
    [cut!, good!],
  ]) {
    expect(render(mergeCopies(copies)).match(/not a real \.woff2/gu)).toHaveLength(1);
  }
});

test("a directory name shows no secret", () => {
  const [row] = rows(scan(file(`keys/${GITHUB_TOKEN}/a.bin`), file(`keys/${GITHUB_TOKEN}/b.bin`)));
  expect(row).toStartWith("2 .bin files in keys/ghp_");
  expect(row).not.toContain(GITHUB_TOKEN);
});
