import prettyBytes from "pretty-bytes";
import { isSymlink, type SkillFile } from "../core/skill/files.ts";
import { byExplanation, type AboutFile, type Finding, type Severity } from "../core/scan/index.ts";
import { maskPath, shownPlace } from "../core/scan/redact.ts";
import { rulePage } from "../core/scan/rule-list.ts";
import { plural } from "../core/plural.ts";
import {
  block,
  blue,
  bold,
  dim,
  headline,
  holdsControl,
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

// What the scan knows of the file beside the detail.
const contentOf = (
  { program, notReal, traits }: AboutFile = { directory: "", traits: [] },
): string => {
  if (!program && notReal) return `, not a real ${notReal}`;
  const known = program ? [program] : traits;
  return known.length > 0 ? ` (${known.join(", ")})` : "";
};

const detailOf = (finding: Finding, section: Severity): SafeText => {
  const marks = [
    ...(finding.severity === section ? [] : [finding.severity]),
    ...(finding.confidence === "low" ? ["low confidence"] : []),
    ...(finding.accepted ? ["accepted"] : []),
  ];
  const detail = safe`${sentenceOf(finding)}${contentOf(finding.about)}`;
  return marks.length > 0 ? safe`${detail}${dim(` (${marks.join(", ")})`)}` : detail;
};

const LINE_BREAK = /[\u2028\u2029]/u;

// A folded line hides the names of its files, so a name must not be able to hold a surprise.
const isOrdinary = (path: string): boolean => !holdsControl(path) && !LINE_BREAK.test(path);

// Findings with the same key are equal in all that the scan knows, but for the name of the file.
// Any other finding is its own key.
const foldKey = (finding: Finding): string | Finding => {
  const { severity, confidence, accepted, detail, file, about } = finding;
  const equal = severity === "warn" && confidence === "high" && !accepted;
  if (!equal || !file || !isOrdinary(file)) return finding;
  if (!about || about.program || about.notReal) return finding;
  return JSON.stringify([detail, about.directory, about.ending, about.traits]);
};

const foldedLine = ({ detail, about }: Finding, count: number): SafeText => {
  const { directory, ending, traits } = about!;
  const known = [...(ending ? [ending] : []), ...traits];
  const files = `${plural(count, detail)}${known.length > 0 ? ` (${known.join(", ")})` : ""}`;
  return safe`    ${files} in ${maskPath(directory)} ${dim("(list them with --verbose)")}`;
};

export interface RenderOptions {
  // Print the equal file-type findings of a directory as one line, which points to `--verbose`.
  fold?: boolean;
}

const renderRuleGroup = (group: Finding[], section: Severity, fold: boolean): SafeText[] => {
  const { rule, help, hint } = group[0]!;
  const lines = [safe`  ${bold(rule)}: ${help}`];
  const named = Map.groupBy(group, ({ file }) => file);
  const keyOf = (finding: Finding): string | Finding =>
    fold && named.get(finding.file)!.length === 1 ? foldKey(finding) : finding;
  const rows = [...Map.groupBy(group, keyOf).values()];
  const width = rows.reduce(
    (widest, [finding, ...more]) =>
      more.length > 0 ? widest : Math.max(widest, widthOf(shownPlace(finding!))),
    0,
  );
  let previous: Finding | undefined;
  for (const [first, ...more] of rows) {
    const finding = first!;
    if (more.length > 0) {
      lines.push(foldedLine(finding, more.length + 1));
      previous = undefined;
      continue;
    }
    const where = shownPlace(finding);
    const repeated = finding.file === previous?.file && finding.line === previous?.line;
    const shown = repeated ? "" : where;
    previous = finding;
    const detail = detailOf(finding, section);
    lines.push(where ? safe`    ${pad(shown, width)}  ${detail}` : safe`    ${detail}`);
  }
  return [...lines, safe`    ${hint}`, safe`    ${dim(`Learn more: ${rulePage(rule)}`)}`];
};

export const renderFindingSections = (
  findings: Finding[],
  { fold = false }: RenderOptions = {},
): SafeText[] =>
  (["critical", "warn", "info"] as const).flatMap((severity) => {
    const bucket = findings.filter((finding) => finding.severity === severity);
    if (bucket.length === 0) return [];
    const heading = bold(SEVERITY_COLOR[severity](sectionTitle(severity, bucket)));
    const groups = byExplanation(bucket).flatMap((group) => renderRuleGroup(group, severity, fold));
    return [joinText([heading, ...groups], "\n")];
  });

export const renderFindings = (
  name: string,
  findings: Finding[],
  options: RenderOptions = {},
): SafeText =>
  findings.length === 0
    ? safe`${skillName(name)}: no findings`
    : joinText(
        [
          safe`${skillName(name)}: ${bold("security scan")}`,
          ...renderFindingSections(findings, options),
        ],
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
