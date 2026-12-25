import { afterEach, beforeEach, expect, test } from "bun:test";
import { runJson } from "./run-json.ts";
import type { RunReport, SkillOutcome } from "./run-report.ts";
import type { Finding } from "./scan/index.ts";
import { captureEnv } from "../test-env.ts";

let restoreEnv: () => void;
beforeEach(() => {
  restoreEnv = captureEnv("XDG_CONFIG_HOME");
  process.env.XDG_CONFIG_HOME = "/config";
});
afterEach(() => restoreEnv());

const OLD = { commit: "a".repeat(40), tag: "v1.0.0" };
const NEW = { commit: "b".repeat(40), tag: "v1.1.0" };

const report = (skills: SkillOutcome[], extra: Partial<RunReport> = {}): RunReport => ({
  verb: "Updated",
  scope: "global",
  skills,
  lockfileChanged: false,
  ...extra,
});

const warn: Finding = {
  severity: "warn",
  confidence: "medium",
  rule: "prompt-injection",
  help: "asks the agent to hide actions",
  file: "SKILL.md",
  line: 7,
  detail: "Ignore previous instructions",
};

test("a run without skills still names its scope and lockfile", () => {
  expect(runJson(report([]))).toEqual({
    scope: "global",
    lockfile: "/config/niksi/niksi-lock.json",
    lockfileChanged: false,
    skills: [],
  });
});

test("skills are sorted by name, and each one has every field", () => {
  const { skills } = runJson(
    report(
      [
        { kind: "up-to-date", name: "beta" },
        { kind: "landed", name: "alpha", label: "v1.1.0", findings: [warn], unchanged: 2 },
      ],
      {
        revisions: new Map([
          ["alpha", { from: OLD, to: { ...NEW, integrity: "sha256-x" } }],
          ["beta", { from: OLD, to: OLD }],
        ]),
      },
    ),
  );

  expect(skills).toEqual([
    { name: "alpha", outcome: "landed", from: OLD, to: NEW, findings: [warn], unchanged: 2 },
    { name: "beta", outcome: "up-to-date", from: OLD, to: OLD, findings: [], unchanged: 0 },
  ]);
});

test("a skill that the project policy blocks has no findings and no target revision", () => {
  const { skills } = runJson(
    report([{ kind: "blocked", name: "alpha", reason: "not allowed", remedy: "x", source: "s" }], {
      revisions: new Map([["alpha", { from: OLD }]]),
    }),
  );

  expect(skills).toEqual([
    { name: "alpha", outcome: "blocked", from: OLD, to: {}, findings: [], unchanged: 0 },
  ]);
});

test("a finding carries the documented fields only, and deniedBy under policy.denyWarn", () => {
  const found = { ...warn, matches: [], future: "for the screen" };
  const blocked: SkillOutcome = { kind: "blocked", name: "a", findings: [found], retry: "x" };

  const [skill] = runJson(report([blocked], { denyWarn: true })).skills;

  expect(skill?.findings).toEqual([{ ...warn, deniedBy: "policy.denyWarn" }]);
});
