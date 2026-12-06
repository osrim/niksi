import * as p from "@clack/prompts";
import {
  hasRecap,
  inGroup,
  LEFT_OUT,
  outcomesOf,
  type Blocked,
  type RunReport,
  type SkillOutcome,
  type StoppedCheck,
} from "../core/run-report.ts";
import type { Finding } from "../core/scan/index.ts";
import { describeWaiting } from "../core/source/release-age.ts";
import { displayLabel } from "../core/source/revision.ts";
import { outro } from "./prompt.ts";
import { plural } from "../core/plural.ts";
import { bold, dim, escapeLine, skillName } from "./style.ts";

const GUTTER = 3;
const INDENT = "  ";

const worstOf = (findings: Finding[]): Finding[] => {
  const critical = findings.filter((finding) => finding.severity === "critical");
  return critical.length > 0 ? critical : findings.filter((finding) => finding.severity === "warn");
};

const where = ({ file, line }: Finding): string => {
  if (!file) return "";
  return ` at ${escapeLine(line ? `${file}:${line}` : file)}`;
};

const hasFindings = (findings: Finding[]): boolean => worstOf(findings).length > 0;

const describeFindings = (findings: Finding[]): string => {
  const worst = worstOf(findings);
  const first = worst[0];
  if (!first) return "no findings";
  return `${plural(worst.length, `${first.severity} finding`)}, ${first.rule}${where(first)}`;
};

const firstLine = (text: string): string => escapeLine(text.split("\n")[0] ?? "");

const describeBlocked = (skill: Blocked): string[] => {
  const name = skillName(skill.name);
  if ("retry" in skill) {
    return [
      `${name}: ${describeFindings(skill.findings)}`,
      `${INDENT}Run in a terminal: ${dim(skill.retry)}`,
    ];
  }
  return [`${name}: ${firstLine(skill.reason)}`, `${INDENT}${skill.remedy}`];
};

const describeCheck = (skill: StoppedCheck): string => {
  switch (skill.kind) {
    case "unreachable":
      return `no upstream: ${firstLine(skill.error)}`;
    case "gone":
      return "no longer in the source";
    case "rewritten":
      return `pinned ref ${escapeLine(skill.pinnedAs)} was rewritten`;
  }
};

const describe = (skill: SkillOutcome): string[] => {
  const name = skillName(skill.name);
  switch (skill.kind) {
    case "landed":
    case "declined":
      return [`${name}: ${describeFindings(skill.findings)}`];
    case "blocked":
      return describeBlocked(skill);
    case "failed":
      return [`${name}: ${firstLine(skill.error)}`];
    case "waiting":
      return [`${name}: ${describeWaiting(displayLabel(skill.to), skill.age)}`];
    case "unreachable":
    case "gone":
    case "rewritten":
      return [`${name}: ${describeCheck(skill)}`];
    default:
      return [];
  }
};

type Log = (message: string) => void;

const HEADINGS: Record<(typeof LEFT_OUT)[number], { title: string; log: Log }> = {
  declined: { title: "Declined", log: p.log.info },
  waiting: { title: "Waiting", log: p.log.info },
  failed: { title: "Failed", log: p.log.error },
  blocked: { title: "Blocked", log: p.log.warn },
};

const printGroup = (title: string, skills: SkillOutcome[], log: Log): void => {
  if (skills.length === 0) return;
  log(
    [
      bold(`${title} (${skills.length})`),
      ...skills.flatMap(describe).map((line) => `${INDENT}${line}`),
    ].join("\n"),
  );
};

const width = (): number => Math.max(40, (process.stdout.columns || 80) - GUTTER);

interface Row {
  text: string;
  width: number;
  empty: boolean;
}

// Names wrap at commas, and continuation rows indent under the heading.
const wrapNames = (head: string, names: string[], columns: number): string => {
  const rows: Row[] = [{ text: head, width: Bun.stringWidth(head), empty: false }];
  for (const [index, name] of names.entries()) {
    const comma = index < names.length - 1 ? "," : "";
    const wide = Bun.stringWidth(escapeLine(name) + comma);
    let row = rows.at(-1)!;
    if (!row.empty && row.width + 1 + wide > columns) {
      row = { text: INDENT, width: INDENT.length, empty: true };
      rows.push(row);
    }
    row.text += `${row.empty ? "" : " "}${skillName(name)}${comma}`;
    row.width += (row.empty ? 0 : 1) + wide;
    row.empty = false;
  }
  return rows.map((row) => row.text).join("\n");
};

type Landed = Extract<SkillOutcome, { kind: "landed" }>;

// An add names one revision, an update names its range, and a local source has no label.
const headOf = (verb: string, { label, change }: Landed): string => {
  const moved = change !== undefined && change.stat === undefined ? ", no file changes" : "";
  if (label === "") return `${verb}${moved}:`;
  return `${verb} ${change ? "" : "@ "}${escapeLine(label)}${moved}:`;
};

const printLanded = (report: RunReport): void => {
  const landed = outcomesOf(report, "landed");
  for (const [head, group] of Map.groupBy(landed, (skill) => headOf(report.verb, skill))) {
    p.log.success(
      wrapNames(
        head,
        group.map((skill) => skill.name),
        width(),
      ),
    );
  }
};

const lastLine = (report: RunReport): string => {
  const added = inGroup(report, "landed").length;
  const others = LEFT_OUT.map((kind) => [kind, inGroup(report, kind).length] as const).filter(
    ([, count]) => count > 0,
  );
  const total = added + others.reduce((sum, [, count]) => sum + count, 0);
  const counted =
    others.length > 0 ? `${added} of ${plural(total, "skill")}` : plural(added, "skill");
  const parts = [
    `${report.verb} ${counted} (${report.scope}).`,
    ...(others.length > 0
      ? [`${others.map(([kind, count]) => `${count} ${kind}`).join(", ")}.`]
      : []),
    ...(report.lockfileChanged && report.scope === "project" ? ["Commit niksi-lock.json."] : []),
  ];
  return parts.join(" ");
};

export const printRecap = (report: RunReport): void => {
  for (const kind of LEFT_OUT) {
    const { title, log } = HEADINGS[kind];
    printGroup(title, inGroup(report, kind), log);
  }
  printGroup(
    `${report.verb} with findings`,
    outcomesOf(report, "landed").filter((skill) => hasFindings(skill.findings)),
    p.log.warn,
  );
  printLanded(report);
  outro(lastLine(report));
};

// A run that tried to land no skill ends with its no-op message instead.
export const finishRun = (report: RunReport, noop: string): void => {
  if (hasRecap(report)) printRecap(report);
  else outro(noop);
};
