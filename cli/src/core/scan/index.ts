import type { SkillFile } from "../skill/files.ts";
import { readArchives } from "./archive.ts";
import { capDetail, redact } from "./redact.ts";
import { defaultScanners, finding } from "./rules.ts";
import type { Rule } from "./rules.ts";
import { gated, rank } from "./severity.ts";
import { readSkill, type SkillText } from "./skill-text.ts";

export type Severity = "info" | "warn" | "critical";

export type Confidence = "low" | "medium" | "high";

// One place a rule matched. `text` is the matched text before redaction, so it is never shown as is.
export interface Match {
  severity: Severity;
  line?: number | undefined;
  text: string;
  quiet?: boolean;
  // Offset of the match in `text`, for the excerpt.
  at?: number;
  // What the finding shows for this match when the rule does not quote `text`.
  detail?: string;
  // A second text the match rests on, such as the command that runs a download. It is compared like
  // `text`, and quoted after it when `evidenceLine` is set.
  evidence?: string | undefined;
  evidenceLine?: number | undefined;
}

export interface Finding {
  severity: Severity;
  confidence: Confidence;
  rule: Rule;
  help: string;
  file?: string;
  line?: number;
  detail: string;
  accepted?: true;
  deniedBy?: "policy.denyWarn";
  // Every match of the rule in the file. Only `scanMatches` keeps it.
  matches?: Match[];
}

// What a rule reports for one file.
export type Detected = Pick<Finding, "severity" | "line" | "detail" | "matches">;

export interface ScannedSkill {
  name: string;
  files: SkillFile[];
}

export type Scanner = (skill: SkillText) => Finding[];

export const CRITICAL_EXIT = 3;

export const criticalRules = (findings: Finding[]): Rule[] =>
  [
    ...new Set(
      findings.filter((found) => found.severity === "critical").map((found) => found.rule),
    ),
  ].toSorted();

export const markAccepted = (findings: Finding[], acceptedRules: readonly string[]): Finding[] =>
  findings.map((found) =>
    found.severity === "critical" && acceptedRules.includes(found.rule)
      ? { ...found, accepted: true }
      : found,
  );

export const deniedWarn = (found: Finding, denyWarn: boolean | undefined): boolean =>
  denyWarn === true && found.severity === "warn";

export const markDenyWarn = (findings: Finding[], denyWarn: boolean | undefined): Finding[] =>
  findings.map((found) =>
    deniedWarn(found, denyWarn) ? { ...found, deniedBy: "policy.denyWarn" } : found,
  );

const scan = (skill: ScannedSkill): Finding[] => {
  const { members, unread } = readArchives(skill.files);
  const unscanned = unread.map(({ file, detail }) =>
    finding("archive-contents", { severity: "warn", file, detail }),
  );
  const read = readSkill([...skill.files, ...members]);
  return [...defaultScanners.flatMap((scanner) => scanner(read)), ...unscanned].toSorted(
    (a, b) => rank(b.severity) - rank(a.severity),
  );
};

export const shownDetail = (detail: string): string => capDetail(redact(detail));

// A rule that keeps no match list has one match: its whole detail.
const matchesOf = ({ matches, severity, line, detail, confidence }: Finding): Match[] =>
  matches?.map((match) => ({ ...match, severity: gated(match.severity, confidence) })) ?? [
    { severity, line, text: detail },
  ];

export const scanMatches = (skill: ScannedSkill): (Finding & { matches: Match[] })[] =>
  scan(skill).map((found) =>
    Object.assign(found, { matches: matchesOf(found), detail: shownDetail(found.detail) }),
  );

export const runScanners = (skill: ScannedSkill): Finding[] =>
  scan(skill).map(({ matches: _matches, ...found }) =>
    Object.assign(found, { detail: shownDetail(found.detail) }),
  );
