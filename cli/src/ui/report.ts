import prettyBytes from "pretty-bytes";
import { isSymlink, type SkillFile } from "../core/skill/files.ts";
import { byExplanation, type Finding, type Severity } from "../core/scan/index.ts";
import { maskPath, shownPlace } from "../core/scan/redact.ts";
import { rulePage } from "../core/scan/rule-list.ts";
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
  safe`${maskPath(file.path)} (${isSymlink(file.mode) ? "symlink" : prettyBytes(file.content.length)})`;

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

const sentenceOf = ({ detail, phrase }: Finding): SafeText => {
  if (!phrase) return block(detail);
  const { start, end } = phrase;
  return safe`${block(detail.slice(0, start))}${bold(block(detail.slice(start, end)))}${block(detail.slice(end))}`;
};

const detailOf = (finding: Finding, section: Severity): SafeText => {
  const marks = [
    ...(finding.severity === section ? [] : [finding.severity]),
    ...(finding.confidence === "low" ? ["low confidence"] : []),
    ...(finding.accepted ? ["accepted"] : []),
  ];
  const detail = sentenceOf(finding);
  return marks.length > 0 ? safe`${detail}${dim(` (${marks.join(", ")})`)}` : detail;
};

const renderRuleGroup = (group: Finding[], section: Severity): SafeText[] => {
  const { rule, help, hint } = group[0]!;
  const lines = [safe`  ${bold(rule)}: ${help}`];
  const width = group.reduce(
    (widest, finding) => Math.max(widest, widthOf(shownPlace(finding))),
    0,
  );
  let previous: Finding | undefined;
  for (const finding of group) {
    const where = shownPlace(finding);
    const repeated = finding.file === previous?.file && finding.line === previous?.line;
    const shown = repeated ? "" : where;
    previous = finding;
    const detail = detailOf(finding, section);
    lines.push(where ? safe`    ${pad(shown, width)}  ${detail}` : safe`    ${detail}`);
  }
  return [...lines, safe`    ${hint}`, safe`    ${dim(`Learn more: ${rulePage(rule)}`)}`];
};

export const renderFindingSections = (findings: Finding[]): SafeText[] =>
  (["critical", "warn", "info"] as const).flatMap((severity) => {
    const bucket = findings.filter((finding) => finding.severity === severity);
    if (bucket.length === 0) return [];
    const heading = bold(SEVERITY_COLOR[severity](sectionTitle(severity, bucket)));
    return [
      joinText(
        [heading, ...byExplanation(bucket).flatMap((group) => renderRuleGroup(group, severity))],
        "\n",
      ),
    ];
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
