import { afterEach, describe, expect, test } from "bun:test";
import type { Finding } from "../core/scan/index.ts";
import { MODE_EXEC, MODE_FILE, type SkillFile } from "../core/skill/files.ts";
import { captureOutput, setInteractive } from "../test-output.ts";
import { reviewDecisions } from "./decisions.ts";
import { reviewSkills, stopsOn } from "./gate.ts";

const finding = (severity: Finding["severity"], rule: Finding["rule"]): Finding => ({
  severity,
  confidence: "high",
  rule,
  help: `${rule} help`,
  detail: `${rule} fired`,
});

describe("stopsOn", () => {
  test("info findings alone pass", () => {
    expect(stopsOn([finding("info", "external-url")], {})).toBeNull();
  });

  test("a warn finding stops", () => {
    expect(stopsOn([finding("info", "external-url"), finding("warn", "executable")], {})).toBe(
      "warn",
    );
  });

  test("a critical finding outranks a warn finding", () => {
    expect(
      stopsOn([finding("warn", "executable"), finding("critical", "curl-pipe-shell")], {}),
    ).toBe("critical");
  });

  test("-y skips the warn stop", () => {
    expect(stopsOn([finding("warn", "executable")], { yes: true })).toBeNull();
  });

  test("-y never answers the critical gate", () => {
    expect(stopsOn([finding("critical", "hooks")], { yes: true })).toBe("critical");
  });

  test("an unset -y stops like a false one", () => {
    expect(stopsOn([finding("warn", "executable")], {})).toBe("warn");
  });

  test.each([
    { critical: "critical", warn: "warn", mixed: "critical" },
    { yes: false, critical: "critical", warn: "warn", mixed: "critical" },
    { yes: true, critical: "critical", warn: null, mixed: "critical" },
    {
      dangerousSkipCriticalApproval: false,
      critical: "critical",
      warn: "warn",
      mixed: "critical",
    },
    {
      yes: false,
      dangerousSkipCriticalApproval: false,
      critical: "critical",
      warn: "warn",
      mixed: "critical",
    },
    {
      yes: true,
      dangerousSkipCriticalApproval: false,
      critical: "critical",
      warn: null,
      mixed: "critical",
    },
    {
      dangerousSkipCriticalApproval: true,
      critical: null,
      warn: "warn",
      mixed: "warn",
    },
    {
      yes: false,
      dangerousSkipCriticalApproval: true,
      critical: null,
      warn: "warn",
      mixed: "warn",
    },
    {
      yes: true,
      dangerousSkipCriticalApproval: true,
      critical: null,
      warn: null,
      mixed: null,
    },
  ])("review options %j preserve independent approval and warn stops", (options) => {
    expect(stopsOn([finding("critical", "hooks")], options)).toBe(options.critical);
    expect(stopsOn([finding("warn", "executable")], options)).toBe(options.warn);
    expect(stopsOn([finding("critical", "hooks"), finding("warn", "executable")], options)).toBe(
      options.mixed,
    );
    expect(stopsOn([finding("info", "external-url")], options)).toBeNull();
    expect(stopsOn([], options)).toBeNull();
  });
});

describe("stopsOn with denyWarn", () => {
  test("a warn finding needs approval like a critical one", () => {
    expect(stopsOn([finding("warn", "executable")], { denyWarn: true })).toBe("critical");
  });

  test("-y does not accept a warn finding", () => {
    expect(stopsOn([finding("warn", "executable")], { yes: true, denyWarn: true })).toBe(
      "critical",
    );
  });

  test("the dangerous flag skips it, as it skips a critical finding", () => {
    expect(
      stopsOn([finding("warn", "executable")], {
        dangerousSkipCriticalApproval: true,
        denyWarn: true,
      }),
    ).toBeNull();
  });

  test("info findings still pass", () => {
    expect(stopsOn([finding("info", "external-url")], { yes: true, denyWarn: true })).toBeNull();
  });
});

const ADD = reviewDecisions("Install");

const skillMd = (text: string): SkillFile => ({
  path: "SKILL.md",
  content: Buffer.from(text),
  mode: MODE_FILE,
});

const scriptedSkill = (name: string) => ({
  name,
  files: [
    skillMd(`---\nname: ${name}\n---\n`),
    { path: "run.sh", content: Buffer.from("echo hi\n"), mode: MODE_EXEC },
  ],
});

describe("reviewSkills", () => {
  const savedExitCode = process.exitCode;
  afterEach(() => {
    process.exitCode = savedExitCode;
  });

  test("returns the findings of every reviewed skill, blocked or approved", async () => {
    const output = captureOutput();
    const restoreTty = setInteractive(false);
    try {
      const clean = {
        name: "clean",
        files: [skillMd("---\nname: clean\n---\n")],
      };
      const hooked = {
        name: "hooked",
        files: [
          skillMd("---\nname: hooked\n---\n"),
          { path: "hooks.json", content: Buffer.from("{}\n"), mode: MODE_FILE },
        ],
      };

      const result = await reviewSkills([clean, hooked], { yes: true }, ADD);

      expect(result.approved).toEqual([clean]);
      expect(result.blocked).toEqual([hooked]);
      expect(result.findings.get("clean")).toEqual([]);
      expect(result.findings.get("hooked")?.map(({ severity }) => severity)).toContain("critical");
      expect(output.text()).toContain("▲  hooked: blocked");
      expect(output.text()).not.toContain("skipped");
    } finally {
      restoreTty();
      output.restore();
    }
  });

  test("lists a clean skill on one line, and every file only with verbose", async () => {
    const restoreTty = setInteractive(false);
    const skill = {
      name: "clean",
      files: [
        skillMd("---\nname: clean\n---\n"),
        { path: "notes.md", content: Buffer.from("hello\n"), mode: MODE_FILE },
      ],
    };
    try {
      const compact = captureOutput();
      await reviewSkills([skill], { yes: true }, ADD);
      compact.restore();
      const verbose = captureOutput();
      await reviewSkills([skill], { yes: true, verbose: true }, ADD);
      verbose.restore();

      expect(compact.text()).toContain("clean: no findings (2 files)");
      expect(compact.text()).not.toContain("notes.md");
      expect(verbose.text()).toContain("notes.md (6 B)");
      expect(verbose.text()).toContain("clean: 2 files");
    } finally {
      restoreTty();
    }
  });

  test("a batch of 6 clean, 2 warn, and 1 critical skill: one line per clean skill, findings above files", async () => {
    const output = captureOutput();
    const restoreTty = setInteractive(false);
    try {
      const clean = ["a", "b", "c", "d", "e", "f"].map((name) => ({
        name,
        files: [skillMd(`---\nname: ${name}\n---\n`)],
      }));
      const hooked = {
        name: "hooked",
        files: [
          skillMd("---\nname: hooked\n---\n"),
          { path: "hooks.json", content: Buffer.from("{}\n"), mode: MODE_FILE },
        ],
      };

      await reviewSkills(
        [...clean, scriptedSkill("warn1"), scriptedSkill("warn2"), hooked],
        {
          yes: true,
        },
        ADD,
      );

      const lines = output.text().split("\n");
      for (const { name } of clean) {
        expect(lines.filter((line) => line.slice(3).startsWith(`${name}: `))).toEqual([
          `◆  ${name}: no findings (1 file)`,
        ]);
      }
      for (const [name, file] of [
        ["warn1", "run.sh"],
        ["warn2", "run.sh"],
        ["hooked", "hooks.json"],
      ] as const) {
        const head = lines.findIndex((line) => line.endsWith(`${name}: security scan`));
        const listed = lines.findIndex((line, i) => i > head && line.includes(`${file} (`));
        const found = lines.findIndex((line, i) => i > head && line.includes(`${file}  `));
        expect(head).toBeGreaterThan(-1);
        expect(found).toBeGreaterThan(head);
        expect(listed).toBeGreaterThan(found);
      }
    } finally {
      restoreTty();
      output.restore();
    }
  });

  test("reviews clean skills first, then warn, then critical, each question under its own block", async () => {
    const output = captureOutput();
    const restoreTty = setInteractive(true);
    const asked: { name: string; shown: string }[] = [];
    try {
      const hooked = {
        name: "hooked",
        files: [
          skillMd("---\nname: hooked\n---\n"),
          { path: "hooks.json", content: Buffer.from("{}\n"), mode: MODE_FILE },
        ],
      };
      const clean = (name: string) => ({
        name,
        files: [skillMd(`---\nname: ${name}\n---\n`)],
      });

      await reviewSkills(
        [hooked, scriptedSkill("warn1"), clean("a"), scriptedSkill("warn2"), clean("b")],
        {},
        {
          approve: (skill) => {
            asked.push({ name: skill.name, shown: output.text() });
            return Promise.resolve(true);
          },
          pickDependencies: () => Promise.resolve([]),
        },
      );

      const text = output.text();
      const heads = [
        "a: no findings",
        "b: no findings",
        "warn1: security scan",
        "warn2: security scan",
        "hooked: security scan",
      ];
      const at = heads.map((head) => text.indexOf(head));
      expect(at.every((index) => index > -1)).toBe(true);
      expect(at).toEqual(at.toSorted((x, y) => x - y));
      expect(asked.map(({ name }) => name)).toEqual(["warn1", "warn2", "hooked"]);
      for (const { name, shown } of asked) {
        const block = shown.slice(shown.lastIndexOf(`${name}: security scan`));
        for (const other of heads.filter((head) => !head.startsWith(`${name}:`))) {
          expect(block).not.toContain(other);
        }
      }
    } finally {
      restoreTty();
      output.restore();
    }
  });

  test("a changed skill shows its range and diff stat in place of its files, and every file only with verbose", async () => {
    const restoreTty = setInteractive(false);
    const skill = {
      ...scriptedSkill("delta"),
      change: { range: "v1.0.0 → v1.1.0", stat: " run.sh | 1 +\n 1 file changed, 1 insertion(+)" },
    };
    try {
      const compact = captureOutput();
      await reviewSkills([skill], { yes: true }, ADD);
      compact.restore();
      const verbose = captureOutput();
      await reviewSkills([skill], { yes: true, verbose: true }, ADD);
      verbose.restore();

      const lines = compact.text().split("\n");
      const head = lines.findIndex((line) => line.endsWith("delta: v1.0.0 → v1.1.0"));
      expect(head).toBeGreaterThan(-1);
      expect(lines[head + 1]).toBe("│   run.sh | 1 +");
      expect(lines.findIndex((line) => line.includes("warn finding"))).toBeGreaterThan(head + 2);
      expect(compact.text()).not.toContain("run.sh (8 B)");
      expect(compact.text()).not.toContain("SKILL.md (");
      expect(verbose.text()).toContain("delta: 2 files");
      expect(verbose.text()).toContain("run.sh (8 B)");
      expect(verbose.text()).toContain("delta: v1.0.0 → v1.1.0");
    } finally {
      restoreTty();
    }
  });

  test("escapes control characters in the file names of the review note", async () => {
    const output = captureOutput();
    const restoreTty = setInteractive(false);
    try {
      const hostile = `notes\u001B[2J\u202E.md`;
      await reviewSkills(
        [
          {
            name: "hostile",
            files: [
              skillMd("---\nname: hostile\n---\n"),
              {
                path: hostile,
                content: Buffer.from("hello\n"),
                mode: MODE_FILE,
              },
            ],
          },
        ],
        { yes: true, verbose: true },
        ADD,
      );

      expect(output.raw()).not.toContain("\u001B[2J");
      expect(output.raw()).not.toContain("\u202E");
      expect(output.text()).toContain("notes^[[2J<U+202E>.md (6 B)");
    } finally {
      restoreTty();
      output.restore();
    }
  });

  test("escapes control characters in a skill name and its warnings", async () => {
    const output = captureOutput();
    const restoreTty = setInteractive(false);
    try {
      const name = "evil\u001B[2J\u202Eab";
      await reviewSkills(
        [
          {
            name,
            files: [skillMd("---\ndescription: hi\n---\n")],
            warnings: [`${name}: invalid skill name.`],
          },
        ],
        { yes: true },
        ADD,
      );

      expect(output.raw()).not.toContain("\u001B[2J");
      expect(output.raw()).not.toContain("\u202E");
      expect(output.text()).toContain("evil^[[2J<U+202E>ab: invalid skill name.");
    } finally {
      restoreTty();
      output.restore();
    }
  });

  test.each([
    [true, "approved"],
    [false, "declined"],
  ] as const)(
    "with denyWarn in a terminal, -y still asks the critical question about the warn findings, answer %p",
    async (answer, outcome) => {
      const output = captureOutput();
      const restoreTty = setInteractive(true);
      const asked: { stop: string; rules: string[] }[] = [];
      try {
        const script = scriptedSkill("script");
        const result = await reviewSkills(
          [script],
          { yes: true, denyWarn: true },
          {
            approve: (_skill, stop, findings) => {
              asked.push({ stop, rules: findings.map(({ rule }) => rule) });
              return Promise.resolve(answer);
            },
            pickDependencies: () => Promise.resolve([]),
          },
        );

        expect(asked).toEqual([{ stop: "critical", rules: ["executable"] }]);
        expect(result[outcome]).toEqual([script]);
        if (outcome === "declined") expect(output.text()).toContain("●  script: declined");
      } finally {
        restoreTty();
        output.restore();
      }
    },
  );

  test("with denyWarn, a warn finding blocks the skill without a terminal and names the rule", async () => {
    const output = captureOutput();
    const restoreTty = setInteractive(false);
    try {
      const script = scriptedSkill("script");

      const result = await reviewSkills([script], { yes: true, denyWarn: true }, ADD);

      expect(result.blocked).toEqual([script]);
      expect(process.exitCode).toBe(3);
      expect(output.text()).toContain(
        "script: review warn findings in a terminal. niksi.json sets policy.denyWarn.",
      );
    } finally {
      restoreTty();
      output.restore();
    }
  });
});
