import { afterEach, beforeEach, expect, test } from "bun:test";
import type { RunReport, SkillOutcome } from "../core/run-report.ts";
import type { Finding } from "../core/scan/index.ts";
import { captureOutput, type CapturedOutput } from "../test-output.ts";
import { countLine, printRecap, withCommitHint } from "./recap.ts";

let output: CapturedOutput;

beforeEach(() => {
  output = captureOutput();
});

afterEach(() => {
  output.restore();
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
  expect(lines().at(-1)).toContain("Added 0 of 1 skill (global). 1 blocked.");
  expect(output.text()).not.toContain("Commit");
});

test("the commit hint appears only when the project lockfile changed", () => {
  printRecap(report([landed("alpha"), landed("bravo")], { lockfileChanged: false }));
  expect(lines().at(-1)).toContain("Added 2 skills (project).");
  expect(output.text()).not.toContain("Commit");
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
  expect(withCommitHint(line, "project", true)).toBe(
    "Removed 1 skill (project). Commit niksi-lock.json.",
  );
  expect(withCommitHint(line, "project", false)).toBe(line);
  expect(withCommitHint("Removed 1 skill (global).", "global", true)).toBe(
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
  expect(lines().at(-1)).toContain("Installed 0 of 1 skill (project). 1 kept your edits.");
});
