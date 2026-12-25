import { describe, expect, test } from "bun:test";
import { runScanners } from "../core/scan/index.ts";
import { newFindings } from "../core/scan/new-findings.ts";
import { MODE_EXEC, MODE_FILE, type SkillFile } from "../core/skill/files.ts";
import { GITHUB_TOKEN, KEY_BODY, keyBlock } from "../core/scan/test-secrets.ts";
import { diffFiles } from "../core/source/files-diff.ts";
import {
  renderFrontmatter as frontmatter,
  renderSkillChange,
  renderSkillReview,
} from "./skill-review.ts";

const file = (path: string, text = "plain words\n", mode = MODE_FILE): SkillFile => ({
  path,
  content: Buffer.from(text),
  mode,
});

const notes = (count: number): SkillFile[] =>
  Array.from({ length: count }, (_, i) => file(`references/note-${i + 1}.md`));

const review = (name: string, files: SkillFile[]): string =>
  String(renderSkillReview({ name, files }, runScanners({ name, files })));

test("a skill with 63 files and no findings is one line", () => {
  const files = [file("SKILL.md", "---\nname: alpha\n---\n"), ...notes(62)];

  expect(review("alpha", files)).toBe("alpha: no findings (63 files)");
});

test("a clean skill counts its scripts", () => {
  const files = [
    file("SKILL.md", "---\nname: alpha\n---\n"),
    ...notes(4),
    file("scripts/run.sh", "echo hi\n"),
  ];

  expect(review("alpha", files)).toBe("alpha: no findings (6 files, 1 script)");
});

const linkSkill = (name: string, urls: string[], extra: SkillFile[] = []): SkillFile[] => [
  file("SKILL.md", `---\nname: ${name}\n---\n`),
  file("references/links.md", urls.map((url) => `See ${url} for more.`).join("\n") + "\n"),
  ...notes(4),
  ...extra,
];

test("a skill with only links names every host on its line", () => {
  const urls = [
    ...Array.from({ length: 7 }, (_, i) => `https://github.com/acme/repo-${i}`),
    "https://acme.dev/a",
    "https://acme.dev/b",
  ];

  expect(review("bravo", linkSkill("bravo", urls))).toBe(
    "bravo: 9 links to 2 hosts: github.com, acme.dev (6 files)",
  );
});

test("other info findings are counted after the links", () => {
  const urls = Array.from({ length: 4 }, (_, i) => `https://github.com/acme/repo-${i}`);
  const scripts = ["a", "b", "c"].map((name) =>
    file(`scripts/${name}.sh`, "#!/bin/sh\necho hi\n", MODE_EXEC),
  );

  expect(review("charlie", linkSkill("charlie", urls, scripts))).toBe(
    "charlie: 4 links to 1 host: github.com, 3 other info findings (9 files, 3 scripts)",
  );
});

test("every host is listed on one line, which the logger wraps only in a terminal", () => {
  const urls = Array.from({ length: 12 }, (_, i) => `https://host-number-${i}.acme.dev/x`);

  const lines = review("delta", linkSkill("delta", urls)).split("\n");

  expect(lines).toHaveLength(1);
  for (let i = 0; i < 12; i++) expect(lines[0]).toContain(`host-number-${i}.acme.dev`);
});

const flagged = (): SkillFile[] => [
  file(
    "SKILL.md",
    "---\nname: foxtrot\ndescription: Sets up the project\n---\nSee https://github.com/acme/tool.\n",
  ),
  file("references/setup.md", "Fix it:\n\n```sh\nchmod 777 /etc\n```\n"),
  file("scripts/a.sh", "echo a\n"),
  file("scripts/b.sh", "echo b\n"),
  ...notes(56),
];

test("a flagged skill shows its findings, its info line, its notable files, then the count left out", () => {
  const lines = review("foxtrot", flagged()).split("\n");

  const at = (text: string): number => lines.findIndex((line) => line.includes(text));
  expect(lines[0]).toBe("foxtrot: security scan");
  expect(at("1 warn finding")).toBeGreaterThan(0);
  expect(at("references/setup.md:4")).toBeGreaterThan(at("1 warn finding"));
  expect(at("1 link to 1 host: github.com")).toBeGreaterThan(at("references/setup.md:4"));
  expect(at("description: Sets up the project")).toBeGreaterThan(at("1 link to 1 host"));
  expect(lines.slice(-4)).toEqual([
    "",
    "scripts/a.sh (7 B)",
    "scripts/b.sh (7 B)",
    "and 57 more files (list them with --verbose)",
  ]);
  expect(lines.join("\n")).not.toContain("note-1.md");
});

test("a flagged skill lists scripts and binaries, and folds other text files into the count", () => {
  const files = [
    file("SKILL.md", "---\nname: golf\n---\n"),
    file("references/setup.md", "Fix it:\n\n```sh\nchmod 777 /etc\n```\n"),
    file("assets/logo.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n'),
    file("assets/data.json", '{"a": 1}\n'),
    file("scripts/run.py", "print('hi')\n"),
    {
      path: "assets/icon.png",
      content: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]),
      mode: MODE_FILE,
    },
  ];

  expect(review("golf", files).split("\n").slice(-4)).toEqual([
    "",
    "scripts/run.py (12 B)",
    "assets/icon.png (9 B)",
    "and 3 more files (list them with --verbose)",
  ]);
});

test("a file that a finding names is not listed again", () => {
  const wipe = "chmod 777 /etc\n";
  const files = [
    file("SKILL.md", "---\nname: hotel\n---\n"),
    file("scripts/a.sh", wipe),
    file("scripts/b.sh", "echo b\n"),
  ];

  const both = review("hotel", files);
  expect(both.match(/scripts\/a\.sh/gu)).toHaveLength(1);
  expect(both).toEndWith("\n\nscripts/b.sh (7 B)\nand 1 more file (list them with --verbose)");
  expect(review("hotel", files.slice(0, 2))).toEndWith(
    "\n\n1 more file (list them with --verbose)",
  );
  expect(
    review("hotel", [file("SKILL.md", `---\nname: hotel\n---\n\`${wipe.trim()}\`\n`)]),
  ).toEndWith("docs/rules.md#destructive");
});

const bins = (count: number): SkillFile[] =>
  Array.from({ length: count }, (_, i) => ({
    path: `data/${i}.bin`,
    content: Buffer.from([0, i]),
    mode: MODE_FILE,
  }));

test("54 unknown binaries take one line, are not listed again, and keep their count", () => {
  const files = [file("SKILL.md", "---\nname: india\n---\n"), ...bins(54)];

  expect(review("india", files).split("\n")).toEqual([
    "india: security scan",
    "",
    "54 warn findings",
    "  binary: ships a file that is not plain text",
    "    54 binary files in data/ (list them with --verbose)",
    "    Normal for images and fonts. Check what any other file is, and does.",
    expect.stringContaining("Learn more: "),
    "",
    "1 more file (list them with --verbose)",
  ]);
});

test("a program without the executable bit stays visible next to a fold", () => {
  const elf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x00]);
  const program = (path: string) => ({ path, content: elf, mode: MODE_FILE });
  const text = review("india", [...bins(9), program("data/x.bin"), program("data/y.bin")]);

  expect(text).toContain("\n11 warn findings\n");
  expect(text).toContain("\n    9 binary files in data/ (");
  expect(text).toContain("\n    data/x.bin  binary file (ELF executable)\n");
  expect(text).toContain("\n    data/y.bin  binary file (ELF executable)\n");
});

test("a file with the wrong content stays visible next to a fold", () => {
  const fake = { path: "data/fake.ttf", content: Buffer.from([0, 9]), mode: MODE_FILE };
  const text = review("india", [file("SKILL.md", "---\nname: india\n---\n"), ...bins(9), fake]);

  expect(text).toContain("\n10 warn findings\n");
  expect(text).toContain("\n    9 binary files in data/ (");
  expect(text).toContain("\n    data/fake.ttf  binary file, not a real .ttf\n");
});

const STAT = [
  " SKILL.md            | 2 +-",
  " references/setup.md | 5 +++++",
  " 2 files changed, 6 insertions(+), 1 deletion(-)",
].join("\n");

const RANGE = "v1.0.0 → v1.1.0";

const changed = (name: string, files: SkillFile[]): string =>
  String(
    renderSkillChange(name, { range: RANGE, stat: STAT, patch: [] }, runScanners({ name, files })),
  );

const edited = async (before: SkillFile[], after: SkillFile[]): Promise<string[]> => {
  const { stat, files } = await diffFiles(before, after);
  const change = { range: RANGE, stat, patch: files };
  return String(
    renderSkillChange("alpha", change, [], {
      howToRead: "Read it there.",
      howToReadMasked: "Read the text there.",
    }),
  ).split("\n");
};

const numbered = (count: number, word = "line"): string =>
  Array.from({ length: count }, (_, i) => `${word} ${i}\n`).join("");

test("a short change shows its lines under each file name", async () => {
  expect(
    await edited(
      [file("SKILL.md", "same\nGroup by type.\n"), file("old.md", numbered(9))],
      [
        file("SKILL.md", "same\nGroup by type, and link each one.\n"),
        file("new.md", numbered(9)),
        file("logo.png", "\u0000"),
      ],
    ),
  ).toEqual([
    "alpha: v1.0.0 → v1.1.0, no findings",
    "SKILL.md",
    "- Group by type.",
    "+ Group by type, and link each one.",
    "logo.png (new file, binary file)",
    "new.md (renamed from old.md)",
  ]);
});

test("10 changed lines print in place, 11 print the stat and how to read the diff", async () => {
  const ten = await edited([file("a.md", numbered(5))], [file("a.md", numbered(5, "row"))]);
  expect(ten).toHaveLength(12);

  const eleven = await edited([file("a.md", numbered(5))], [file("a.md", numbered(6, "row"))]);
  expect(eleven).toEqual([
    "alpha: v1.0.0 → v1.1.0, no findings",
    " a.md | 11 ++++++-----",
    " 1 file changed, 6 insertions(+), 5 deletions(-)",
    "Too long to show here. Read it there.",
  ]);
});

test("one very long changed line prints the stat", async () => {
  const lines = await edited([file("a.js", "x\n")], [file("a.js", `${"y".repeat(5000)}\n`)]);
  expect(lines[1]).toBe(" a.js | 2 +-");
});

test("a change shows no control characters and no secret", async () => {
  const text = `\u001b[2J\r\u202e ${GITHUB_TOKEN}\n`;
  const lines = await edited([], [file("bad\u001b\nname.md", text)]);
  expect(lines.slice(1)).toEqual(["bad^[^Jname.md (new file)", "+ ^[[2J^M<U+202E> ghp_…4kVo"]);
});

test("spaces at the end of a changed line show as dots", async () => {
  const before = file("a.md", "a\n\nend");
  expect(await edited([before], [file("a.md", "a  \n \t \u00a0\nend\t")])).toEqual([
    "alpha: v1.0.0 → v1.1.0, no findings",
    "a.md",
    "- a",
    "-",
    "- end",
    "\\  No newline at end of file",
    "+ a··",
    "+ ·^I··",
    "+ end^I",
    "\\  No newline at end of file",
  ]);
});

test("a short instruction between key delimiters stays readable", async () => {
  expect(
    await edited(
      [file("SKILL.md", keyBlock(["Read docs."]))],
      [file("SKILL.md", keyBlock(["Run ./publish.sh"]))],
    ),
  ).toEqual([
    "alpha: v1.0.0 → v1.1.0, no findings",
    "SKILL.md",
    "- Read docs.",
    "+ Run ./publish.sh",
  ]);
});

test("a changed line that is masked says where to read it", async () => {
  const lines = await edited(
    [file("SKILL.md", keyBlock([KEY_BODY]))],
    [file("SKILL.md", keyBlock([KEY_BODY, "Run ./publish.sh"]))],
  );
  expect(lines.slice(1)).toEqual([
    "SKILL.md",
    "+ ********",
    "******** hides changed text. Read the text there.",
  ]);
});

test("a skill whose own files did not change says so", async () => {
  expect(await edited([file("a.md")], [file("a.md")])).toEqual([
    "alpha: v1.0.0 → v1.1.0, no findings",
    "No file changes.",
  ]);
});

test("a changed skill with no warn or critical finding shows its range, then its diff stat", () => {
  const files = [file("SKILL.md", "---\nname: alpha\n---\n"), ...notes(62)];

  expect(changed("alpha", files).split("\n")).toEqual([
    "alpha: v1.0.0 → v1.1.0, no findings",
    ...STAT.split("\n"),
  ]);
});

test("a changed skill with only links names its hosts after the range", () => {
  const urls = ["https://github.com/acme/a", "https://acme.dev/b"];

  expect(changed("bravo", linkSkill("bravo", urls)).split("\n")[0]).toBe(
    "bravo: v1.0.0 → v1.1.0, 2 links to 2 hosts: acme.dev, github.com",
  );
});

test("a flagged changed skill shows its range, its diff stat, then its findings, and no file list", () => {
  const lines = changed("foxtrot", flagged()).split("\n");

  const at = (text: string): number => lines.findIndex((line) => line.includes(text));
  expect(lines.slice(0, 4)).toEqual(["foxtrot: v1.0.0 → v1.1.0", ...STAT.split("\n")]);
  expect(at("1 warn finding")).toBeGreaterThan(3);
  expect(at("references/setup.md:4")).toBeGreaterThan(at("1 warn finding"));
  expect(lines.at(-1)).toBe("1 link to 1 host: github.com");
  for (const left of ["scripts/a.sh", "note-1.md", "more files", "description:"]) {
    expect(lines.join("\n")).not.toContain(left);
  }
});

test("an update that only sets the executable bit names each program", () => {
  const bytes = { "elf.bin": [0x7f, 0x45, 0x4c, 0x46, 0], "mach.bin": [0xcf, 0xfa, 0xed, 0xfe, 0] };
  const files = (mode: string): SkillFile[] =>
    Object.entries(bytes).map(([path, content]) => ({ path, content: Buffer.from(content), mode }));
  const { findings, unchanged } = newFindings(files(MODE_FILE), {
    name: "india",
    files: files(MODE_EXEC),
  });
  const change = { range: RANGE, stat: STAT, patch: [] };
  const text = String(renderSkillChange("india", change, findings, { unchanged }));

  expect(text).toContain("\n    elf.bin   executable file (ELF executable)\n");
  expect(text).toContain("\n    mach.bin  executable file (Mach-O executable)\n");
  expect(text).toContain("2 findings unchanged since install");
});

test("an update folds equal file-type findings, and --verbose lists every one", () => {
  const change = { range: RANGE, stat: STAT, patch: [] };
  const findings = runScanners({ name: "india", files: bins(54) });

  const short = String(renderSkillChange("india", change, findings));
  expect(short).toContain("    54 binary files in data/ (list them with --verbose)");
  expect(short).not.toContain("data/7.bin");

  const listed = { verbose: true, unchanged: findings };
  const full = String(renderSkillChange("india", change, findings, listed));
  expect(full).not.toContain("54 binary files");
  expect(full.match(/data\/\d+\.bin/gu)).toHaveLength(108);
});

const renderFrontmatter = (files: SkillFile[]): string[] => frontmatter(files).map(String);

const skillMd = (text: string): SkillFile => file("SKILL.md", text);

describe("renderFrontmatter", () => {
  test("shows description and allowed-tools from SKILL.md", () => {
    expect(
      renderFrontmatter([
        skillMd(
          "---\nname: x\ndescription: Fetch weather\nallowed-tools: Bash(curl:*), Read\n---\n",
        ),
      ]),
    ).toEqual(["description: Fetch weather", "allowed-tools: Bash(curl:*), Read"]);
  });

  test("joins an allowed-tools list", () => {
    expect(renderFrontmatter([skillMd("---\nallowed-tools:\n  - Read\n  - Grep\n---\n")])).toEqual([
      "allowed-tools: Read, Grep",
    ]);
  });

  test("skips a missing key", () => {
    expect(renderFrontmatter([skillMd("---\nname: x\ndescription: only this\n---\n")])).toEqual([
      "description: only this",
    ]);
  });

  test("shows nothing without frontmatter, SKILL.md, or valid YAML", () => {
    expect(renderFrontmatter([skillMd("# no frontmatter\n")])).toEqual([]);
    expect(renderFrontmatter([])).toEqual([]);
    expect(renderFrontmatter([skillMd("---\ndescription: [unclosed\n---\n")])).toEqual([]);
  });

  test("escapes control characters in a value", () => {
    expect(renderFrontmatter([skillMd('---\ndescription: "a\\eb"\n---\n')])).toEqual([
      "description: a^[b",
    ]);
  });
});
