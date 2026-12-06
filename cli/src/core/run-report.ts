import type { Scope } from "./paths.ts";
import type { Finding } from "./scan/index.ts";
import type { Labelled } from "./source/revision.ts";

export type SkillOutcome =
  | { kind: "landed"; name: string; label: string; findings: Finding[] }
  | { kind: "declined"; name: string; findings: Finding[] }
  | { kind: "waiting"; name: string; to: Labelled; age: number }
  | { kind: "failed"; name: string; error: string }
  | { kind: "blocked"; name: string; findings: Finding[]; retry: string };

export type OutcomeKind = SkillOutcome["kind"];

export interface RunReport {
  verb: string;
  scope: Scope;
  skills: SkillOutcome[];
  lockfileChanged: boolean;
}

// Worst last, the order the recap and its last line use.
export const LEFT_OUT: Exclude<OutcomeKind, "landed">[] = [
  "declined",
  "waiting",
  "failed",
  "blocked",
];

export const outcomesOf = <K extends OutcomeKind>(
  report: RunReport,
  kind: K,
): Extract<SkillOutcome, { kind: K }>[] =>
  report.skills.filter((skill): skill is Extract<SkillOutcome, { kind: K }> => skill.kind === kind);
