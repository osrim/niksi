import prettyBytes from "pretty-bytes";
import { isSymlink, type SkillFile } from "../core/skill/files.ts";
import type { Finding, Severity } from "../core/scan/index.ts";
import { plural } from "../core/plural.ts";
import {
  block,
  blue,
  bold,
  dim,
  headline,
  joinText,
  orange,
  pad,
  red,
  safe,
  skillName,
  widthOf,
  type Paint,
  type Printable,
  type SafeText,
} from "./style.ts";
import { log } from "./log.ts";

export const logError = (message: Printable): void =>
  log.error(headline(red)(message), { output: process.stderr });

export const logWarn = (message: Printable): void =>
  log.warn(headline(orange)(message), { output: process.stderr });

export const logInfo = (message: Printable): void => log.info(message, { output: process.stderr });

export const logSkillError = (name: string, cause: unknown): void =>
  logError(safe`${skillName(name)}: ${block((cause as Error).message)}`);

export const reviewWarn = (message: Printable): void => log.warn(headline(orange)(message));

export const fileLabel = (file: SkillFile): SafeText =>
  safe`${file.path} (${isSymlink(file.mode) ? "symlink" : prettyBytes(file.content.length)})`;

export const renderFiles = (files: SkillFile[]): SafeText => joinText(files.map(fileLabel), "\n");

const LOG_BY_SEVERITY: Record<Severity, (message: Printable) => void> = {
  info: log.info,
  warn: log.warn,
  critical: log.error,
};

const SEVERITY_COLOR: Record<Severity, Paint> = {
  critical: red,
  warn: orange,
  info: blue,
};

const sectionTitle = (severity: Severity, bucket: Finding[]): string =>
  plural(bucket.length, `${severity} finding`);

const detailOf = (finding: Finding): SafeText => {
  const marks = [
    ...(finding.confidence === "low" ? ["low confidence"] : []),
    ...(finding.accepted ? ["accepted"] : []),
  ];
  const detail = block(finding.detail);
  return marks.length > 0 ? safe`${detail}${dim(` (${marks.join(", ")})`)}` : detail;
};

const locationOf = (finding: Finding): string => {
  if (!finding.file) return "";
  return finding.line ? `${finding.file}:${finding.line}` : finding.file;
};

const renderRuleGroup = (group: Finding[]): SafeText[] => {
  const lines = [safe`  ${bold(group[0]!.rule)}${dim(`: ${group[0]!.help}`)}`];
  const width = group.reduce(
    (widest, finding) => Math.max(widest, widthOf(locationOf(finding))),
    0,
  );
  let previous: Finding | undefined;
  for (const finding of group) {
    const where = locationOf(finding);
    const repeated = finding.file === previous?.file && finding.line === previous?.line;
    const shown = repeated ? "" : where;
    previous = finding;
    const detail = detailOf(finding);
    lines.push(where ? safe`    ${pad(shown, width)}  ${detail}` : safe`    ${detail}`);
  }
  return lines;
};

export const renderFindingSections = (findings: Finding[]): SafeText[] =>
  (["critical", "warn", "info"] as const).flatMap((severity) => {
    const bucket = findings.filter((finding) => finding.severity === severity);
    if (bucket.length === 0) return [];
    const groups = [...Map.groupBy(bucket, (finding) => finding.rule).values()];
    const heading = bold(SEVERITY_COLOR[severity](sectionTitle(severity, bucket)));
    return [joinText([heading, ...groups.flatMap(renderRuleGroup)], "\n")];
  });

export const renderFindings = (name: string, findings: Finding[]): SafeText =>
  findings.length === 0
    ? safe`${skillName(name)}: no findings`
    : joinText(
        [safe`${skillName(name)}: ${bold("security scan")}`, ...renderFindingSections(findings)],
        "\n\n",
      );

export const logBySeverity = (message: Printable, findings: Finding[]): void => {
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
