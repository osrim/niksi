import { expect, test } from "bun:test";
import {
  exitCodeOf,
  groupOf,
  hasRecap,
  inGroup,
  noTerminalExitCode,
  outcomesOf,
  type RunReport,
  type SkillOutcome,
} from "./run-report.ts";

const REVISION = { commit: "a".repeat(40) };

const report = (skills: SkillOutcome[]): RunReport => ({
  verb: "Updated",
  scope: "project",
  skills,
  lockfileChanged: false,
});

test.each<[SkillOutcome, ReturnType<typeof groupOf>]>([
  [{ kind: "landed", name: "a", label: "", findings: [] }, "landed"],
  [{ kind: "declined", name: "a", findings: [] }, "declined"],
  [{ kind: "waiting", name: "a", to: REVISION, age: 60 }, "waiting"],
  [{ kind: "kept", name: "a" }, "kept"],
  [{ kind: "failed", name: "a", error: "nope" }, "failed"],
  [{ kind: "blocked", name: "a", findings: [], retry: "nik update a -p" }, "blocked"],
  [{ kind: "up-to-date", name: "a" }, null],
  [{ kind: "not-selected", name: "a" }, null],
  [{ kind: "pinned", name: "a", from: REVISION, to: REVISION }, null],
])("%o is in the %p group", (skill, group) => {
  expect(groupOf(skill)).toBe(group);
});

test.each<[SkillOutcome, SkillOutcome]>([
  [
    { kind: "unreachable", name: "a", error: "offline", requested: true },
    { kind: "unreachable", name: "a", error: "offline", requested: false },
  ],
  [
    { kind: "gone", name: "a", requested: true },
    { kind: "gone", name: "a", requested: false },
  ],
  [
    {
      kind: "rewritten",
      name: "a",
      pinnedAs: "v1",
      expected: REVISION,
      actual: REVISION,
      requested: true,
    },
    {
      kind: "rewritten",
      name: "a",
      pinnedAs: "v1",
      expected: REVISION,
      actual: REVISION,
      requested: false,
    },
  ],
])("a stopped check fails the run only when requested: %o", (requested, unrequested) => {
  expect(groupOf(requested)).toBe("failed");
  expect(groupOf(unrequested)).toBeNull();
});

test("inGroup and outcomesOf keep report order, and only counted skills make a recap", () => {
  const skills: SkillOutcome[] = [
    { kind: "failed", name: "b", error: "nope" },
    { kind: "gone", name: "c", requested: true },
    { kind: "gone", name: "d", requested: false },
    { kind: "failed", name: "e", error: "nope" },
  ];

  expect(inGroup(report(skills), "failed").map(({ name }) => name)).toEqual(["b", "c", "e"]);
  expect(outcomesOf(report(skills), "gone").map(({ name }) => name)).toEqual(["c", "d"]);
  expect(hasRecap(report(skills))).toBe(true);
  expect(hasRecap(report([{ kind: "up-to-date", name: "a" }, skills[2]!]))).toBe(false);
});

const LANDED: SkillOutcome = { kind: "landed", name: "a", label: "", findings: [] };
const DECLINED: SkillOutcome = { kind: "declined", name: "b", findings: [] };
const WAITING: SkillOutcome = { kind: "waiting", name: "c", to: REVISION, age: 60 };
const KEPT: SkillOutcome = { kind: "kept", name: "d" };
const FAILED: SkillOutcome = { kind: "failed", name: "e", error: "nope" };
const BLOCKED: SkillOutcome = { kind: "blocked", name: "f", findings: [], retry: "nik update f" };
const REFUSED: SkillOutcome = {
  kind: "blocked",
  name: "g",
  reason: "source not allowed",
  remedy: "Remove it.",
  source: "https://github.com/evil/skills",
};
const unreachable = (requested: boolean): SkillOutcome => ({
  kind: "unreachable",
  name: "h",
  error: "offline",
  requested,
});
const gone = (requested: boolean): SkillOutcome => ({ kind: "gone", name: "i", requested });
const rewritten = (requested: boolean): SkillOutcome => ({
  kind: "rewritten",
  name: "j",
  pinnedAs: "v1",
  expected: REVISION,
  actual: REVISION,
  requested,
});

test.each<[number, SkillOutcome[]]>([
  [0, []],
  [0, [LANDED]],
  [0, [DECLINED]],
  [0, [WAITING]],
  [1, [KEPT]],
  [1, [FAILED]],
  [3, [BLOCKED]],
  [3, [REFUSED]],
  [1, [unreachable(true)]],
  [0, [unreachable(false)]],
  [1, [gone(true)]],
  [0, [gone(false)]],
  [1, [rewritten(true)]],
  [0, [rewritten(false)]],
  [0, [{ kind: "up-to-date", name: "k" }]],
  [0, [{ kind: "pinned", name: "k", from: REVISION, to: REVISION }]],
  [0, [{ kind: "disabled", name: "k" }]],
  [0, [{ kind: "not-selected", name: "k" }]],
  [0, [{ kind: "not-confirmed", name: "k" }]],
  [0, [LANDED, DECLINED, WAITING, gone(false)]],
  [1, [FAILED, LANDED, DECLINED]],
  [1, [LANDED, KEPT, WAITING]],
  [3, [BLOCKED, FAILED, KEPT, LANDED]],
  [3, [gone(true), LANDED, REFUSED]],
])("a run exits %i for %o", (code, skills) => {
  expect(exitCodeOf(report(skills))).toBe(code);
});

test("an unwritten report file exits 1, and a blocked skill still exits 3", () => {
  expect(exitCodeOf({ ...report([LANDED]), reportFileFailed: true })).toBe(1);
  expect(exitCodeOf({ ...report([BLOCKED]), reportFileFailed: true })).toBe(3);
});

test("a prompt without a terminal exits 3 only after a blocked skill", () => {
  expect(noTerminalExitCode()).toBe(2);
  expect(noTerminalExitCode(report([FAILED, DECLINED]))).toBe(2);
  expect(noTerminalExitCode(report([FAILED, REFUSED]))).toBe(3);
});
