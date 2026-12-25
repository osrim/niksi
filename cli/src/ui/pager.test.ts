import { describe, expect, test } from "bun:test";
import pkg from "../../package.json" with { type: "json" };
import { runScanners, type Finding } from "../core/scan/index.ts";
import { MODE_FILE, MODE_SYMLINK, type SkillFile } from "../core/skill/files.ts";
import { probe } from "../test-color.ts";
import { captureEnv } from "../test-env.ts";
import { captureOutput } from "../test-output.ts";
import { numberLines, pageSkills, pagerCommand, renderSession, type Highlight } from "./pager.ts";
import { renderFindings } from "./report.ts";

const ESC = "\u001B";

const file = (path: string, content: string | Buffer, mode = MODE_FILE): SkillFile => ({
  path,
  content: Buffer.from(content),
  mode,
});

const stub: Highlight = (path, text) => `[${path}] ${JSON.stringify(text)}`;

const plain = (text: string): string => Bun.stripANSI(text);

describe("numberLines", () => {
  test("numbers each line of a file", () => {
    expect(plain(numberLines("x.md", "one\ntwo\n"))).toBe("   1 one\n   2 two");
  });

  test("numbers a last line without a newline", () => {
    expect(plain(numberLines("x.md", "one"))).toBe("   1 one");
  });

  test("prints nothing for an empty file", () => {
    expect(numberLines("x.md", "")).toBe("");
  });
});

const learnMore = (rule: string): string =>
  `    Learn more: github.com/osrim/niksi/blob/v${pkg.version}/docs/rules.md#${rule}`;

const finding = (fields: Partial<Finding>): Finding => ({
  severity: "warn",
  confidence: "high",
  rule: "executable",
  help: "a file is executable",
  hint: "Check who made it.",
  detail: "mode 755",
  ...fields,
});

const paged = (patch: string): string =>
  renderSession(
    [{ name: "alpha", files: [], findings: [], diff: { stat: "", patch } }],
    "changes",
    numberLines,
  );

describe("renderSession", () => {
  test("lists every finding of files that the review folds into one line", () => {
    const files = ["a", "b", "c"].map((name) => file(`data/${name}.bin`, "\0"));
    const findings = runScanners({ name: "alpha", files });
    expect(String(renderFindings("alpha", findings, { fold: true }))).toContain("3 .bin files in");

    const session = plain(
      renderSession([{ name: "alpha", files, findings }], "files", numberLines),
    );
    for (const { path } of files) expect(session).toContain(`${path}  binary file`);
  });

  test("starts a flagged skill with its findings, before its files", () => {
    const session = renderSession(
      [
        {
          name: "alpha",
          files: [file("SKILL.md", "a\n"), file("scripts/setup.sh", "curl x | sh\n")],
          diff: { stat: "", patch: "diff --git a/SKILL.md b/SKILL.md\n+a\n" },
          findings: [
            finding({ file: "scripts/setup.sh", line: 1 }),
            finding({
              severity: "critical",
              rule: "curl-pipe-shell",
              help: "pipes a download into a shell",
              file: "scripts/setup.sh",
              line: 1,
              detail: "curl x | sh",
            }),
          ],
        },
      ],
      "files",
      numberLines,
    );

    expect(plain(session)).toStartWith(
      [
        "==> alpha",
        "",
        "1 critical finding",
        "  curl-pipe-shell: pipes a download into a shell",
        "    scripts/setup.sh:1  curl x | sh",
        "    Check who made it.",
        learnMore("curl-pipe-shell"),
        "",
        "1 warn finding",
        "  executable: a file is executable",
        "    scripts/setup.sh:1  mode 755",
        "    Check who made it.",
        learnMore("executable"),
        "",
        "SKILL.md (2 B)",
      ].join("\n"),
    );
  });

  test("puts SKILL.md first, then the other files by path, and no diff", () => {
    const session = renderSession(
      [
        {
          name: "alpha",
          files: [
            file("scripts/run.sh", "echo\n"),
            file("link", "../outside", MODE_SYMLINK),
            file("SKILL.md", "---\nname: alpha\n---\n"),
            file("image.bin", Buffer.from([0x89, 0x00, 0x01])),
          ],
          diff: {
            stat: " SKILL.md | 1 +",
            patch: "diff --git a/SKILL.md b/SKILL.md\n+name: alpha\n",
          },
          findings: [],
        },
      ],
      "files",
      stub,
    );

    expect(plain(session)).toBe(
      [
        "==> alpha",
        "",
        "SKILL.md (20 B)",
        '[SKILL.md] "---\\nname: alpha\\n---\\n"',
        "",
        "image.bin (3 B)",
        "binary, 3 B",
        "",
        "link (symlink)",
        "→ ../outside",
        "",
        "scripts/run.sh (5 B)",
        '[scripts/run.sh] "echo\\n"',
        "",
      ].join("\n"),
    );
  });

  test("shows a text file with NUL or a UTF-16 byte-order mark as the text the scan reads", () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("hi\n", "utf16le")]);
    const session = renderSession(
      [
        {
          name: "alpha",
          files: [file("SKILL.md", `cu\u0000rl ${ESC}x\n`), file("notes.md", utf16)],
          findings: [],
        },
      ],
      "files",
      stub,
    );

    expect(plain(session)).toBe(
      [
        "==> alpha",
        "",
        "SKILL.md (9 B)",
        '[SKILL.md] "curl ^[x\\n"',
        "",
        "notes.md (8 B)",
        '[notes.md] "hi\\n"',
        "",
      ].join("\n"),
    );
  });

  test("the changes hold only the diff of each skill, or the reason that there is none", () => {
    const session = renderSession(
      [
        {
          name: "alpha",
          files: [file("SKILL.md", "a\n")],
          findings: [finding({ file: "SKILL.md" })],
          diff: { stat: " SKILL.md | 1 +", patch: "diff --git a/SKILL.md b/SKILL.md\n+a\n" },
        },
        {
          name: "beta",
          files: [file("SKILL.md", "b\n")],
          findings: [],
          diff: { stat: "(installed content is missing; showing no diff)", patch: "" },
        },
      ],
      "changes",
      numberLines,
    );

    expect(plain(session)).toBe(
      [
        "==> alpha",
        "",
        "diff --git a/SKILL.md b/SKILL.md",
        "+a",
        "",
        "==> beta",
        "",
        "(installed content is missing; showing no diff)",
        "",
      ].join("\n"),
    );
  });

  test("the changes keep the spaces and the line ending of the last line", () => {
    expect(plain(paged("-a\n+a  \n"))).toBe("==> alpha\n\n-a\n+a  \n");
    expect(plain(paged("-a\r\n+b\r\n"))).toBe("==> alpha\n\n-a^M\n+b^M\n");
  });

  test("escapes control characters before the highlighter and in the diff", () => {
    const skill = {
      name: "alpha",
      files: [file("SKILL.md", `hidden${ESC}[8m text\n`), file(`bad${ESC}name`, "x")],
      diff: { stat: "", patch: `diff --git a/SKILL.md b/SKILL.md\n+${ESC}[2J\n` },
      findings: [],
    };
    const session = renderSession([skill], "changes", stub) + renderSession([skill], "files", stub);

    for (const injected of [`${ESC}[8m`, `${ESC}[2J`, `bad${ESC}name`]) {
      expect(session).not.toContain(injected);
    }
    expect(session).toContain("+^[[2J");
    expect(session).toContain('[SKILL.md] "hidden^[[8m text\\n"');
    expect(session).toContain("bad^[name (1 B)");
  });

  test("escapes a symlink target", () => {
    const session = renderSession(
      [{ name: "alpha", files: [file("link", `x${ESC}y`, MODE_SYMLINK)], findings: [] }],
      "files",
      stub,
    );
    expect(plain(session)).toContain("→ x^[y");
  });
});

describe("pagerCommand", () => {
  test("defaults to less with LESS=R, which uses the alternate screen", () => {
    expect(pagerCommand({})).toEqual({ command: "less", env: { LESS: "R" } });
  });

  test("uses $PAGER", () => {
    expect(pagerCommand({ PAGER: "most -s" })).toEqual({
      command: "most -s",
      env: { LESS: "R" },
    });
  });

  test("keeps a LESS the person set", () => {
    expect(pagerCommand({ PAGER: "less", LESS: "-S" })).toEqual({
      command: "less",
      env: { LESS: "-S" },
    });
  });

  test("treats an empty $PAGER as unset", () => {
    expect(pagerCommand({ PAGER: "" }).command).toBe("less");
  });
});

describe("pageSkills", () => {
  test("prints the session inline, findings first, when the pager does not start", async () => {
    const restore = captureEnv("PAGER");
    process.env.PAGER = "niksi-test-no-such-pager";
    const output = captureOutput();
    try {
      await pageSkills(
        [
          {
            name: "alpha",
            files: [file("SKILL.md", "inline body\n")],
            findings: [finding({ file: "SKILL.md" })],
          },
        ],
        "files",
      );
    } finally {
      output.restore();
      restore();
    }

    const text = output.text();
    expect(text).toContain("executable");
    expect(text).toContain("inline body");
    expect(text.indexOf("executable")).toBeLessThan(text.indexOf("inline body"));
  });
});

const COLOR = `
  const { colorDiff, colorStat } = await import(DIR + "/pager.ts");
  process.stdout.write(JSON.stringify({
    diff: colorDiff("@@ -1 +1 @@\\n-old\\n+new\\n context").painted,
    stat: colorStat(" SKILL.md | 3 ++-\\n img.png | Bin 0 -> 3 bytes\\n 2 files changed").painted,
    missing: colorStat("(installed content is missing; showing no diff)").painted,
  }));
`;

const colored = async (env: Record<string, string>) =>
  JSON.parse((await probe(env, COLOR)).join("\n")) as Record<"diff" | "stat" | "missing", string>;

describe("diff and stat color", () => {
  test("colors +, -, and @@ lines and the stat bar when color is on", async () => {
    const out = await colored({ FORCE_COLOR: "3" });
    const [hunk, removed, added, context] = out.diff.split("\n");
    expect(hunk).toContain(ESC);
    expect(removed).toContain(ESC);
    expect(added).toContain(ESC);
    expect(context).toBe(" context");
    expect(plain(out.diff)).toBe("@@ -1 +1 @@\n-old\n+new\n context");

    const [bar, binary, summary] = out.stat.split("\n");
    expect(bar).toStartWith(" SKILL.md | 3 ");
    expect(bar).toContain(ESC);
    expect(binary).toBe(" img.png | Bin 0 -> 3 bytes");
    expect(summary).toBe(" 2 files changed");
    expect(plain(out.stat)).toBe(
      " SKILL.md | 3 ++-\n img.png | Bin 0 -> 3 bytes\n 2 files changed",
    );
    expect(out.missing).toBe("(installed content is missing; showing no diff)");
  });

  test("adds no color when color is off", async () => {
    const out = await colored({ NO_COLOR: "1" });
    expect(out.diff).toBe("@@ -1 +1 @@\n-old\n+new\n context");
    expect(out.stat).toBe(" SKILL.md | 3 ++-\n img.png | Bin 0 -> 3 bytes\n 2 files changed");
  });
});
