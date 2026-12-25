import { afterEach, beforeEach, expect, test } from "bun:test";
import type { RunReport, SkillOutcome } from "../core/run-report.ts";
import type { Finding } from "../core/scan/index.ts";
import { captureOutput, type CapturedOutput } from "../test-output.ts";
import { countLine, finishRun, printRecap, withCommitHint } from "./recap.ts";

let output: CapturedOutput;

beforeEach(() => {
  output = captureOutput();
});

afterEach(() => {
  output.restore();
  process.exitCode = 0;
});

const finding = (over: Partial<Finding> & Pick<Finding, "severity" | "rule">): Finding =>
  ({ confidence: "high", help: "help", detail: "detail", ...over }) as Finding;

const landed = (name: string, findings: Finding[] = [], label = "v1.3.2"): SkillOutcome => ({
  kind: "landed",
  name,
  label,
  findings,
});

const report = (skills: SkillOutcome[], over: Partial<RunReport> = {}): RunReport => ({
  verb: "Added",
  scope: "project",
  skills,
  lockfileChanged: true,
  ...over,
});

const failed: SkillOutcome = { kind: "failed", name: "golf", error: "nope" };
const blocked: SkillOutcome = {
  kind: "blocked",
  name: "india",
  findings: [],
  retry: "nik add acme/multi india -p",
};

const lines = (): string[] => output.text().trimEnd().split("\n");

test("the recap names a blocked skill with its command and ends with the counts", () => {
  printRecap(
    report([
      landed("alpha"),
      landed("delta", [finding({ severity: "warn", rule: "allowed-tools" as Finding["rule"] })]),
      {
        kind: "blocked",
        name: "india",
        findings: [
          finding({ severity: "warn", rule: "executable" as Finding["rule"], file: "run.sh" }),
          finding({
            severity: "critical",
            rule: "curl-pipe-shell" as Finding["rule"],
            file: "scripts/setup.sh",
            line: 3,
          }),
        ],
        retry: "nik add acme/multi india -p",
      },
    ]),
  );

  const text = output.text();
  expect(text).toContain("Blocked (1)");
  expect(text).toContain("india: 1 critical finding, curl-pipe-shell at scripts/setup.sh:3");
  expect(text).toContain("Run in a terminal: nik add acme/multi india -p");
  expect(text).toContain("Added with findings (1)");
  expect(text).toContain("delta: 1 warn finding, allowed-tools");
  expect(text).toContain("Added @ v1.3.2: alpha, delta");
  expect(text.indexOf("Blocked (1)")).toBeLessThan(text.indexOf("Added with findings (1)"));
  expect(text.indexOf("Added with findings (1)")).toBeLessThan(text.indexOf("Added @ v1.3.2"));
  expect(lines().at(-1)).toContain(
    "Added 2 of 3 skills (project). 1 blocked. Commit niksi-lock.json.",
  );
});

test("a retry command escapes the control characters of a path in the source", () => {
  const retry = "nik add ./col 'plugins/\u001B[2J/skills/demo' -p";
  printRecap(report([{ kind: "blocked", name: "demo", findings: [], retry }]));
  expect(output.text()).toContain("nik add ./col 'plugins/^[[2J/skills/demo' -p");
});

test("a newline in the source of a policy reason keeps the whole reason", () => {
  const reason = "source local:./a\nb is not allowed by policy.sources in niksi.json";
  const remedy = "Remove it with nik remove demo -p.";
  printRecap(report([{ kind: "blocked", name: "demo", reason, remedy, source: "local:./a\nb" }]));
  expect(output.text()).toContain(
    "demo: source local:./a^Jb is not allowed by policy.sources in niksi.json\n",
  );
});

test("the recap lists declined, waiting, and failed skills under their headings, worst last", () => {
  printRecap(
    report([
      { kind: "failed", name: "echo", error: "destination exists\nRemove it first." },
      landed("alpha"),
      { kind: "waiting", name: "foxtrot", to: { tag: "v2.0.0" }, age: 86_400 },
      {
        kind: "declined",
        name: "golf",
        findings: [finding({ severity: "warn", rule: "destructive" as Finding["rule"] })],
      },
    ]),
  );

  const text = output.text();
  const order = ["Declined (1)", "Waiting (1)", "Failed (1)", "Added @ v1.3.2: alpha"];
  for (const heading of order) expect(text).toContain(heading);
  expect(order.map((heading) => text.indexOf(heading))).toEqual(
    order.map((heading) => text.indexOf(heading)).toSorted((a, b) => a - b),
  );
  expect(text).toContain("golf: 1 warn finding, destructive");
  expect(text).toContain("foxtrot: v2.0.0 available, 1 day old, waits for cooldown");
  expect(text).toContain("echo: destination exists");
  expect(text).not.toContain("Remove it first.");
  expect(text).not.toContain("Blocked");
  expect(text).not.toContain("with findings");
  expect(lines().at(-1)).toContain(
    "Added 1 of 4 skills (project). 1 declined, 1 waiting, 1 failed. Commit niksi-lock.json.",
  );
});

test("a skill added past findings is listed with its worst finding count", () => {
  printRecap(
    report([
      landed("bravo", [
        finding({ severity: "info", rule: "external-url" as Finding["rule"] }),
        finding({ severity: "warn", rule: "executable" as Finding["rule"], file: "a.sh" }),
        finding({ severity: "warn", rule: "executable" as Finding["rule"], file: "b.sh" }),
      ]),
      landed("charlie", [finding({ severity: "info", rule: "external-url" as Finding["rule"] })]),
    ]),
  );

  const text = output.text();
  expect(text).toContain("Added with findings (1)");
  expect(text).toContain("bravo: 2 warn findings, executable at a.sh");
  expect(text).not.toContain("charlie: ");
  expect(text).toContain("Added @ v1.3.2: bravo, charlie");
});

test("the last line says of M only when a skill was left out, and pluralizes", () => {
  printRecap(report([landed("alpha")]));
  expect(lines().at(-1)).toContain("Added 1 skill (project). Commit niksi-lock.json.");
});

test("the last line counts a run where nothing landed", () => {
  printRecap(
    report(
      [
        {
          kind: "blocked",
          name: "india",
          findings: [finding({ severity: "critical", rule: "hooks" as Finding["rule"] })],
          retry: "nik add ./skills india -g",
        },
      ],
      { scope: "global", lockfileChanged: false },
    ),
  );
  expect(lines().at(-1)).toEndWith("Nothing added. 1 blocked.");
  expect(output.text()).not.toContain("Commit");
});

test("the commit hint appears only when the project lockfile changed", () => {
  printRecap(report([landed("alpha"), landed("bravo")], { lockfileChanged: false }));
  expect(lines().at(-1)).toContain("Added 2 skills (project).");
  expect(output.text()).not.toContain("Commit");
});

const updated = (name: string, label: string, stat?: string): SkillOutcome => ({
  kind: "landed",
  name,
  label,
  findings: [],
  change: {
    from: { tag: "v1.0.0" },
    to: { tag: "v1.1.0" },
    ...(stat === undefined ? {} : { stat }),
  },
});

test("update successes group by revision range, and moved skills get their own line", () => {
  printRecap(
    report(
      [
        updated("alpha", "v1.0.0 → v1.1.0", " SKILL.md | 2 +-\n"),
        updated("bravo", "v1.0.0 → v1.1.0", " SKILL.md | 2 +-\n"),
        updated("charlie", "v1.0.0 → v1.1.0"),
        updated("own", "", " SKILL.md | 1 +\n"),
      ],
      { verb: "Updated" },
    ),
  );

  const text = output.text();
  expect(text).toContain("Updated v1.0.0 → v1.1.0: alpha, bravo\n");
  expect(text).toContain("Updated v1.0.0 → v1.1.0, no file changes: charlie\n");
  expect(text).toContain("Updated: own\n");
  expect(text).not.toContain("@");
  expect(lines().at(-1)).toContain("Updated 4 skills (project). Commit niksi-lock.json.");
});

test.each(["Updated", "Adopted"])("every heading prints in order under %s", (verb) => {
  printRecap(
    report(
      [
        { kind: "failed", name: "echo", error: "disk full" },
        landed("alpha"),
        landed("delta", [finding({ severity: "warn", rule: "destructive" as Finding["rule"] })]),
        { kind: "waiting", name: "foxtrot", to: { tag: "v2.0.0" }, age: 86_400 },
        {
          kind: "blocked",
          name: "india",
          findings: [finding({ severity: "critical", rule: "hooks" as Finding["rule"] })],
          retry: `nik ${verb === "Updated" ? "update" : "adopt"} india -p`,
        },
        { kind: "declined", name: "golf", findings: [] },
      ],
      { verb },
    ),
  );

  const text = output.text();
  const order = [
    "Declined (1)",
    "Waiting (1)",
    "Failed (1)",
    "Blocked (1)",
    `${verb} with findings (1)`,
    `${verb} @ v1.3.2: alpha, delta`,
  ];
  for (const heading of order) expect(text).toContain(heading);
  expect(order.map((heading) => text.indexOf(heading))).toEqual(
    order.map((heading) => text.indexOf(heading)).toSorted((a, b) => a - b),
  );
  expect(lines().at(-1)).toContain(
    `${verb} 2 of 6 skills (project). 1 declined, 1 waiting, 1 failed, 1 blocked. Commit niksi-lock.json.`,
  );
});

test("a skill the project policy blocks shows its reason and remedy under Blocked", () => {
  printRecap(
    report(
      [
        updated("alpha", "v1.0.0 → v1.1.0", " SKILL.md | 2 +-\n"),
        {
          kind: "blocked",
          name: "denied",
          reason: "source o/r is not allowed by policy.sources in niksi.json",
          remedy: "Remove it with nik remove denied -p, or allow its source in niksi.json.",
          source: "https://github.com/o/r",
        },
      ],
      { verb: "Updated" },
    ),
  );

  const text = output.text();
  expect(text).toContain(
    [
      "Blocked (1)",
      "│    denied: source o/r is not allowed by policy.sources in niksi.json",
      "│      Remove it with nik remove denied -p, or allow its source in niksi.json.",
    ].join("\n"),
  );
  expect(lines().at(-1)).toContain("Updated 1 of 2 skills (project). 1 blocked.");
});

test("a requested check that stopped a skill counts as failed, and skills left alone do not count", () => {
  printRecap(
    report(
      [
        updated("alpha", "v1.0.0 → v1.1.0", " SKILL.md | 2 +-\n"),
        { kind: "unreachable", name: "lost", error: "cannot reach x\nmore", requested: true },
        {
          kind: "gone",
          name: "dropped",
          path: "skills/dropped",
          namesakes: ["ops/dropped"],
          removal: "delete",
          remove: "nik remove dropped -p",
          adds: ["nik add o/r ops/dropped -p"],
          requested: true,
        },
        {
          kind: "rewritten",
          name: "retagged",
          pinnedAs: "v2",
          expected: { commit: "a".repeat(40) },
          actual: { commit: "b".repeat(40) },
          requested: true,
        },
        { kind: "unreachable", name: "elsewhere", error: "offline", requested: false },
        { kind: "not-selected", name: "later" },
        { kind: "pinned", name: "held", from: { tag: "v1" }, to: { tag: "v2" } },
        { kind: "up-to-date", name: "fresh" },
        { kind: "disabled", name: "off" },
      ],
      { verb: "Updated" },
    ),
  );

  const text = output.text();
  expect(text).toContain("Failed (3)");
  expect(text).toContain("lost: no upstream: cannot reach x\n");
  expect(text).toContain(
    "dropped: source no longer has skills/dropped. It has a skill with the same name at ops/dropped.\n",
  );
  expect(text).toContain("retagged: pinned ref v2 was rewritten");
  for (const name of ["elsewhere", "later", "held", "fresh", "off"]) {
    expect(text).not.toContain(name);
  }
  expect(lines().at(-1)).toContain("Updated 1 of 4 skills (project). 3 failed.");
});

test("successes fold into wrapped lines of names, one group per revision", () => {
  const names = Array.from({ length: 38 }, (_, index) => `skill-${String(index).padStart(2, "0")}`);
  printRecap(report([...names.map((name) => landed(name)), landed("local-one", [], "")]));

  const text = output.text();
  const rows = text.split("\n").filter((row) => row.includes("skill-"));
  expect(rows.length).toBeGreaterThan(1);
  expect(rows.length).toBeLessThan(10);
  for (const row of rows) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(80);
  expect(text).toContain("Added @ v1.3.2: skill-00, skill-01,");
  expect(text).toContain("skill-37\n");
  expect(text).toContain("Added: local-one");
  expect(lines().at(-1)).toContain("Added 39 skills (project).");
});

test("a count line pluralizes and says of M only when a skill failed", () => {
  expect(countLine({ verb: "Removed", scope: "project", done: 1 })).toBe(
    "Removed 1 skill (project).",
  );
  expect(countLine({ verb: "Enabled", scope: "global", done: 2 })).toBe(
    "Enabled 2 skills (global).",
  );
  expect(countLine({ verb: "Disabled", scope: "project", done: 1, others: { failed: 1 } })).toBe(
    "Disabled 1 of 2 skills (project). 1 failed.",
  );
});

test("the commit hint joins a last line only when the project lockfile changed", () => {
  const line = "Removed 1 skill (project).";
  expect(String(withCommitHint(line, "project", true))).toBe(
    "Removed 1 skill (project). Commit niksi-lock.json.",
  );
  expect(String(withCommitHint(line, "project", false))).toBe(line);
  expect(String(withCommitHint("Removed 1 skill (global).", "global", true))).toBe(
    "Removed 1 skill (global).",
  );
});

const present = (name: string): SkillOutcome => ({
  kind: "landed",
  name,
  label: "abc1234",
  findings: [],
  alreadyPresent: true,
});

test("an install recap counts skills in place, lists kept edits before failures, and names no success", () => {
  printRecap(
    report(
      [
        landed("alpha", [], "abc1234"),
        present("bravo"),
        present("charlie"),
        { kind: "failed", name: "delta", error: "source changed since niksi-lock.json\nRun it." },
        { kind: "kept", name: "echo" },
        { kind: "kept", name: "foxtrot" },
      ],
      { verb: "Installed", fold: "counts", lockfileChanged: false },
    ),
  );

  const text = output.text();
  const order = [
    "Kept your edits (2)",
    "Failed (1)",
    "3 skills in place: 1 written, 2 already present",
  ];
  for (const part of order) expect(text).toContain(part);
  expect(order.map((part) => text.indexOf(part))).toEqual(
    order.map((part) => text.indexOf(part)).toSorted((a, b) => a - b),
  );
  expect(text).toContain("echo: modified since install");
  expect(text).toContain("delta: source changed since niksi-lock.json");
  expect(text).not.toContain("alpha");
  expect(text).not.toContain("Installed @");
  expect(lines().at(-1)).toContain(
    "Installed 3 of 6 skills (project). 2 kept your edits, 1 failed.",
  );
});

test("an install recap where nothing landed prints no counts line", () => {
  printRecap(
    report([{ kind: "kept", name: "echo" }], {
      verb: "Installed",
      fold: "counts",
      lockfileChanged: false,
    }),
  );

  expect(output.text()).not.toContain("in place");
  expect(lines().at(-1)).toContain("Nothing installed. 1 kept your edits.");
});

test.each<[string, Partial<RunReport>, number, string]>([
  ["a blocked skill", { skills: [blocked, failed, landed("alpha")] }, 3, "1 failed, 1 blocked."],
  ["a failed skill", { skills: [failed, landed("alpha")] }, 1, "Added 1 of 2 skills (project)."],
  ["no skill to count", { skills: [{ kind: "up-to-date", name: "a" }] }, 0, "Nothing to add."],
  [
    "an unwritten report file",
    { skills: [], reportFileFailed: true },
    1,
    "Nothing to add. Could not write the report.",
  ],
  [
    "landed skills and an unwritten report file",
    { skills: [landed("alpha")], reportFileFailed: true },
    1,
    "Added 1 skill (project). Could not write the report. Commit niksi-lock.json.",
  ],
])("a run with %s ends with the exit code of its report", (_state, over, code, line) => {
  finishRun(report([], over), "Nothing to add.");

  expect(process.exitCode).toBe(code);
  expect(lines().at(-1)).toContain(line);
});

test("for every mix of outcomes, the last line names the reason for the exit code", () => {
  const outcomes: SkillOutcome[] = [
    landed("alpha"),
    { kind: "declined", name: "bravo", findings: [] },
    { kind: "waiting", name: "charlie", to: { tag: "v2.0.0" }, age: 60 },
    { kind: "kept", name: "delta" },
    {
      kind: "gone",
      name: "echo",
      path: "skills/echo",
      namesakes: [],
      removal: "delete",
      remove: "nik remove echo -p",
      adds: [],
      requested: true,
    },
    failed,
    blocked,
  ];
  for (let mix = 1; mix < 2 ** outcomes.length; mix++) {
    const skills = outcomes.filter((_, index) => (mix >> index) % 2 === 1);
    for (const reportFileFailed of [false, true]) {
      printRecap(report(skills, { reportFileFailed }));

      const line = lines().at(-1)!;
      const fails = /failed|kept your edits|Could not write/u.test(line);
      expect([line, process.exitCode]).toEqual([
        line,
        line.includes("blocked") ? 3 : fails ? 1 : 0,
      ]);
    }
  }
});

const moved = (name: string, range: string): SkillOutcome => ({
  ...(landed(name) as Extract<SkillOutcome, { kind: "landed" }>),
  range,
});

test("an install recap names the skills it moved, removed, and kept", () => {
  const kept = { disabled: false, paths: [`${process.cwd()}/.claude/skills/x`] };

  printRecap(
    report(
      [
        moved("alpha", "v1.0.0 → v1.1.0"),
        moved("bravo", "v1.0.0 → v1.1.0"),
        moved("charlie", "v2 → v3"),
      ],
      {
        verb: "Installed",
        fold: "counts",
        leftovers: [
          { name: "delta", disabled: false, kind: "removed" },
          { name: "echo", disabled: true, kind: "removed" },
          { name: "foxtrot", kind: "edited", ...kept },
          { name: "golf", kind: "not-created", ...kept },
          { name: "hotel", kind: "copied", ...kept },
          { name: "india", disabled: false, kind: "needed", paths: ["alpha"] },
          { name: "juliett", kind: "only-copy", ...kept },
        ],
      },
    ),
  );

  const text = output.text();
  const order = [
    "3 skills in place: 3 written, 0 already present",
    "  v1.0.0 → v1.1.0: alpha, bravo",
    "  v2 → v3: charlie",
    "Removed 1 skill that niksi-lock.json no longer has: delta",
    "Kept 1 copied skill that niksi-lock.json no longer has: hotel",
    "Delete it yourself if you do not need it: .claude/skills/x",
    "Kept 1 edited skill that niksi-lock.json no longer has: foxtrot",
    "Delete it yourself if you do not need the edits: .claude/skills/x",
    "Kept 1 skill that niksi-lock.json no longer has: golf",
    "Kept 1 skill that niksi-lock.json no longer has: juliett",
    "There is no other source for it, so this is the only copy. Delete it yourself if you do not need it: .claude/skills/x",
    "Kept 1 skill that niksi-lock.json no longer has: india",
    "These skills need files in its folder: alpha",
    "Removed 1 skill that niksi-lock.json disables: echo",
    "Installed 3 skills",
  ].map((line) => text.indexOf(line));
  expect(order).not.toContain(-1);
  expect(order).toEqual(order.toSorted((a, b) => a - b));
  expect(process.exitCode).toBe(0);
});

test("a run with leftovers and no skill to install still names them", () => {
  finishRun(
    report([], {
      verb: "Installed",
      leftovers: [{ name: "alpha", disabled: false, kind: "removed" }],
    }),
    "Nothing to install.",
  );

  expect(output.text()).toMatch(/Removed 1 skill[^]*Nothing to install\./u);
});

test("a hint prints between the added skills and the last line", () => {
  printRecap(report([landed("alpha")]), "Try it: type /alpha in Claude Code.");
  const text = lines().filter((line) => /[a-z]/u.test(line));
  expect(text).toEqual([
    "◆  Added @ v1.3.2: alpha",
    "●  Try it: type /alpha in Claude Code.",
    "└  Added 1 skill (project). Commit niksi-lock.json.",
  ]);
});
