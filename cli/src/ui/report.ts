import prettyBytes from "pretty-bytes";
import { isSymlink, type SkillFile } from "../core/skill/files.ts";
import type { Finding, Severity } from "../core/scan/index.ts";
import { plural } from "../core/plural.ts";
import {
  blue,
  bold,
  dim,
  escapeControl,
  escapeLine,
  orange,
  pad,
  red,
  skillName,
} from "./style.ts";
import { log } from "./log.ts";

const headline =
  (paint: (text: string) => string) =>
  (message: string): string => {
    const [first = "", ...rest] = message.split("\n");
    return [paint(first), ...rest].join("\n");
  };

export const logError = (message: string): void =>
  log.error(headline(red)(message), { output: process.stderr });

export const logWarn = (message: string): void =>
  log.warn(headline(orange)(message), { output: process.stderr });

export const logInfo = (message: string): void => log.info(message, { output: process.stderr });

export const logSkillError = (name: string, cause: unknown): void =>
  logError(`${skillName(name)}: ${(cause as Error).message}`);

export const reviewWarn = (message: string): void => log.warn(headline(orange)(message));

export const fileLabel = (file: SkillFile): string =>
  `${escapeLine(file.path)} (${isSymlink(file.mode) ? "symlink" : prettyBytes(file.content.length)})`;

export const renderFiles = (files: SkillFile[]): string => files.map(fileLabel).join("\n");

const LOG_BY_SEVERITY: Record<Severity, (message: string) => void> = {
  info: log.info,
  warn: log.warn,
  critical: log.error,
};

const SEVERITY_COLOR: Record<Severity, (text: string) => string> = {
  critical: red,
  warn: orange,
  info: blue,
};

const sectionTitle = (severity: Severity, bucket: Finding[]): string =>
  severity === "critical"
    ? `${plural(bucket.length, "critical finding")}`
    : plural(bucket.length, `${severity} finding`);

const detailOf = (finding: Finding): string => {
  const marks = [
    ...(finding.confidence === "low" ? ["low confidence"] : []),
    ...(finding.accepted ? ["accepted"] : []),
  ];
  const detail = escapeControl(finding.detail);
  return marks.length > 0 ? `${detail}${dim(` (${marks.join(", ")})`)}` : detail;
};

const locationOf = (finding: Finding): string => {
  if (!finding.file) return "";
  const file = escapeLine(finding.file);
  return finding.line ? `${file}:${finding.line}` : file;
};

const renderRuleGroup = (group: Finding[]): string[] => {
  const lines = [`  ${bold(group[0]!.rule)}${dim(`: ${group[0]!.help}`)}`];
  const width = group.reduce(
    (widest, finding) => Math.max(widest, Bun.stringWidth(locationOf(finding))),
    0,
  );
  let previous: Finding | undefined;
  for (const finding of group) {
    const where = locationOf(finding);
    const repeated = finding.file === previous?.file && finding.line === previous?.line;
    const shown = repeated ? "" : where;
    previous = finding;
    const detail = detailOf(finding);
    lines.push(where ? `    ${pad(shown, width)}  ${detail}` : `    ${detail}`);
  }
  return lines;
};

export const renderFindingSections = (findings: Finding[]): string[] =>
  (["critical", "warn", "info"] as const).flatMap((severity) => {
    const bucket = findings.filter((finding) => finding.severity === severity);
    if (bucket.length === 0) return [];
    const groups = [...Map.groupBy(bucket, (finding) => finding.rule).values()];
    const heading = bold(SEVERITY_COLOR[severity](sectionTitle(severity, bucket)));
    return [[heading, ...groups.flatMap(renderRuleGroup)].join("\n")];
  });

export const renderFindings = (name: string, findings: Finding[]): string =>
  findings.length === 0
    ? `${skillName(name)}: no findings`
    : [`${skillName(name)}: ${bold("security scan")}`, ...renderFindingSections(findings)].join(
        "\n\n",
      );

export const logBySeverity = (message: string, findings: Finding[]): void => {
  if (findings.length === 0) {
    log.success(message);
    return;
  }
  const worst: Severity = findings.some(
    (finding) => finding.severity === "critical" && !finding.accepted,
  )
    ? "critical"
    : findings.some((finding) => finding.severity !== "info")
      ? "warn"
      : "info";
  LOG_BY_SEVERITY[worst](message);
};

export const logFindings = (name: string, findings: Finding[]): void =>
  logBySeverity(renderFindings(name, findings), findings);
