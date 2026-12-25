import { lockPath, type Scope } from "./paths.ts";
import type { OutcomeKind, RunReport, SkillOutcome } from "./run-report.ts";
import { markDenyWarn, type Finding } from "./scan/index.ts";
import { redact } from "./scan/redact.ts";
import { idsOf, type RevisionIds } from "./verdicts.ts";

type FindingEntry = Pick<
  Finding,
  "severity" | "confidence" | "rule" | "help" | "file" | "line" | "detail" | "accepted" | "deniedBy"
>;

interface SkillEntry {
  name: string;
  outcome: OutcomeKind;
  from: RevisionIds;
  to: RevisionIds;
  findings: FindingEntry[];
  unchanged: number;
  error?: string;
}

export interface RunJson {
  scope: Scope;
  lockfile: string;
  lockfileChanged: boolean;
  error?: string;
  skills: SkillEntry[];
}

// The documented fields only, so a field that a finding gains for the screen stays out of the JSON.
const findingEntry = (finding: Finding): FindingEntry => {
  const { severity, confidence, rule, help, file, line, detail, accepted, deniedBy } = finding;
  return {
    severity,
    confidence,
    rule,
    help,
    ...(file === undefined ? {} : { file }),
    ...(line === undefined ? {} : { line }),
    detail,
    ...(accepted === undefined ? {} : { accepted }),
    ...(deniedBy === undefined ? {} : { deniedBy }),
  };
};

const skillEntry = (skill: SkillOutcome, { revisions, denyWarn }: RunReport): SkillEntry => {
  const { from = {}, to = {} } = revisions?.get(skill.name) ?? {};
  const findings = "findings" in skill ? skill.findings : [];
  return {
    name: skill.name,
    outcome: skill.kind,
    from: idsOf(from),
    to: idsOf(to),
    findings: markDenyWarn(findings, denyWarn).map(findingEntry),
    unchanged: ("unchanged" in skill ? skill.unchanged : undefined) ?? 0,
    ...("error" in skill ? { error: redact(skill.error) } : {}),
  };
};

const byName = (a: SkillEntry, b: SkillEntry): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

// `stoppedBy` is the message of a run that stopped before its end.
export const runJson = (report: RunReport, stoppedBy?: string): RunJson => {
  const error = stoppedBy ?? report.reportFileError;
  return {
    scope: report.scope,
    lockfile: lockPath(report.scope),
    lockfileChanged: report.lockfileChanged,
    ...(error === undefined ? {} : { error: redact(error) }),
    skills: report.skills.map((skill) => skillEntry(skill, report)).toSorted(byName),
  };
};
