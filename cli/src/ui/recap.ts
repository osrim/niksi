import * as p from "@clack/prompts";
import { LEFT_OUT, outcomesOf, type RunReport, type SkillOutcome } from "../core/run-report.ts";
import type { Finding } from "../core/scan/index.ts";
import { describeWaiting } from "../core/source/release-age.ts";
import { displayLabel } from "../core/source/revision.ts";
import { outro } from "./prompt.ts";
import { plural } from "./report.ts";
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

const describe = (skill: SkillOutcome): string[] => {
  const name = skillName(skill.name);
  switch (skill.kind) {
    case "landed":
    case "declined":
      return [`${name}: ${describeFindings(skill.findings)}`];
    case "blocked":
      return [
        `${name}: ${describeFindings(skill.findings)}`,
        `${INDENT}Run in a terminal: ${dim(skill.retry)}`,
      ];
    case "kept":
      return [`${name}: modified since install`];
    case "failed":
      return [`${name}: ${firstLine(skill.error)}`];
    case "waiting":
      return [`${name}: ${describeWaiting(displayLabel(skill.to), skill.age)}`];
  }
};

type Log = (message: string) => void;

const HEADINGS: Record<(typeof LEFT_OUT)[number], { title: string; count: string; log: Log }> = {
  declined: { title: "Declined", count: "declined", log: p.log.info },
  waiting: { title: "Waiting", count: "waiting", log: p.log.info },
  kept: { title: "Kept your edits", count: "kept your edits", log: p.log.info },
  failed: { title: "Failed", count: "failed", log: p.log.error },
  blocked: { title: "Blocked", count: "blocked", log: p.log.warn },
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

const printLanded = (report: RunReport): void => {
  const landed = outcomesOf(report, "landed");
  for (const [label, group] of Map.groupBy(landed, (skill) => skill.label)) {
    const head = label === "" ? `${report.verb}:` : `${report.verb} @ ${escapeLine(label)}:`;
    p.log.success(
      wrapNames(
        head,
        group.map((skill) => skill.name),
        width(),
      ),
    );
  }
};

const printCounts = (report: RunReport): void => {
  const landed = outcomesOf(report, "landed");
  if (landed.length === 0) return;
  const present = landed.filter((skill) => skill.alreadyPresent).length;
  p.log.success(
    `${plural(landed.length, "skill")} in place: ${landed.length - present} written, ${present} already present`,
  );
};

const lastLine = (report: RunReport): string => {
  const total = report.skills.length;
  const added = outcomesOf(report, "landed").length;
  const others = LEFT_OUT.map((kind) => [kind, outcomesOf(report, kind).length] as const).filter(
    ([, count]) => count > 0,
  );
  const counted =
    others.length > 0 ? `${added} of ${plural(total, "skill")}` : plural(added, "skill");
  const parts = [
    `${report.verb} ${counted} (${report.scope}).`,
    ...(others.length > 0
      ? [`${others.map(([kind, count]) => `${count} ${HEADINGS[kind].count}`).join(", ")}.`]
      : []),
    ...(report.lockfileChanged && report.scope === "project" ? ["Commit niksi-lock.json."] : []),
  ];
  return parts.join(" ");
};

export const printRecap = (report: RunReport): void => {
  for (const kind of LEFT_OUT) {
    const { title, log } = HEADINGS[kind];
    printGroup(title, outcomesOf(report, kind), log);
  }
  printGroup(
    `${report.verb} with findings`,
    outcomesOf(report, "landed").filter((skill) => hasFindings(skill.findings)),
    p.log.warn,
  );
  if (report.fold === "counts") printCounts(report);
  else printLanded(report);
  outro(lastLine(report));
};
