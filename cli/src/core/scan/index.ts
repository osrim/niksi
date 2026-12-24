import type { SkillFile } from "../skill/files.ts";
import { readArchives } from "./archive.ts";
import { capDetail, redact } from "./redact.ts";
import { defaultScanners, finding } from "./rules.ts";
import type { Rule } from "./rules.ts";
import { gated, rank } from "./severity.ts";
import { readSkill, type SkillText } from "./skill-text.ts";

export type Severity = "info" | "warn" | "critical";

export type Confidence = "low" | "medium" | "high";

// Text a finding shows, as an excerpt around the offset `at`.
export interface Quote {
  text: string;
  at: number;
  // Text that fits keeps its spacing, as a command to copy does.
  verbatim?: boolean;
}

// One place a rule matched. `text` is the matched text before redaction, so it is never shown as is.
export interface Match {
  severity: Severity;
  line?: number | undefined;
  // What `update` compares.
  text: string;
  // A second text the match rests on, compared like `text`.
  evidence?: string | undefined;
  // A prohibition governs the match.
  quiet?: boolean;
  // What the finding quotes when it is not `text`.
  quote?: Quote;
  // The command that completes the match, quoted after it with its line.
  run?: { line: number; quote: Quote };
  // The finding's own wording, for a rule that quotes nothing.
  detail?: string;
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
