import type { Scope } from "../core/paths.ts";
import type { Finding } from "../core/scan/index.ts";
import { wrapAnsi } from "fast-wrap-ansi";
import { plural } from "../core/plural.ts";
import { renderFindings } from "./report.ts";
import { infoSummary } from "./skill-review.ts";
import { escapeLine } from "./style.ts";

export interface AuditedSkill {
  name: string;
  findings: Finding[];
}

export interface AuditGroups<T extends AuditedSkill = AuditedSkill> {
  clean: T[];
  accepted: T[];
  warn: T[];
  critical: T[];
}

const flags = ({ findings }: AuditedSkill, severity: "critical" | "warn"): boolean =>
  findings.some((finding) => finding.severity === severity && !finding.accepted);

const groupOf = (skill: AuditedSkill): keyof AuditGroups => {
  if (flags(skill, "critical")) return "critical";
  if (flags(skill, "warn")) return "warn";
  return skill.findings.some(({ accepted }) => accepted) ? "accepted" : "clean";
};

export const groupAudited = <T extends AuditedSkill>(skills: T[]): AuditGroups<T> => {
  const groups: AuditGroups<T> = { clean: [], accepted: [], warn: [], critical: [] };
  for (const skill of skills) groups[groupOf(skill)].push(skill);
  return groups;
};

const named = (label: string, skills: AuditedSkill[]): string[] =>
  skills.length === 0
    ? []
    : [`${skills.length} ${label}: ${skills.map(({ name }) => escapeLine(name)).join(", ")}.`];

export const renderAuditBlock = (
  { name, findings }: AuditedSkill,
  width = (process.stdout.columns || 80) - 3,
): string => {
  const summary = infoSummary(findings.filter(({ severity }) => severity === "info"));
  const stops = findings.filter(({ severity }) => severity !== "info");
  return [
    renderFindings(name, stops),
    ...(summary === undefined ? [] : [wrapAnsi(summary, width)]),
  ].join("\n\n");
};

export const cleanCountLine = ({ clean }: AuditGroups): string | undefined =>
  clean.length === 0
    ? undefined
    : `${plural(clean.length, "skill")} with no warn or critical findings`;

export const auditLastLine = (groups: AuditGroups, scope: Scope): string => {
  const total = Object.values(groups).reduce((sum, skills) => sum + skills.length, 0);
  const notes = [
    ...named("accepted", groups.accepted),
    ...named("with warn findings", groups.warn),
    ...named("with critical findings", groups.critical),
  ];
  return [
    `Scanned ${plural(total, "skill")} (${scope}).`,
    ...(notes.length === 0 ? ["No warn or critical findings."] : notes),
  ].join(" ");
};
