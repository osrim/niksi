import { expect, test } from "bun:test";
import {
  groupOf,
  hasRecap,
  inGroup,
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
