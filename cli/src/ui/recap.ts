import type { Scope } from "../core/paths.ts";
import {
  LEFT_OUT,
  outcomesOf,
  type OutcomeKind,
  type RunReport,
  type SkillOutcome,
} from "../core/run-report.ts";
import type { Finding } from "../core/scan/index.ts";
import { describeWaiting } from "../core/source/release-age.ts";
import { displayLabel } from "../core/source/revision.ts";
import { outro } from "./prompt.ts";
import { plural } from "../core/plural.ts";
import { bold, dim, escapeLine, skillName } from "./style.ts";
import { log } from "./log.ts";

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
  declined: { title: "Declined", count: "declined", log: log.info },
  waiting: { title: "Waiting", count: "waiting", log: log.info },
  kept: { title: "Kept your edits", count: "kept your edits", log: log.info },
  failed: { title: "Failed", count: "failed", log: log.error },
  blocked: { title: "Blocked", count: "blocked", log: log.warn },
};

const printGroup = (title: string, skills: SkillOutcome[], write: Log): void => {
  if (skills.length === 0) return;
  write(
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
    log.success(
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
  log.success(
    `${plural(landed.length, "skill")} in place: ${landed.length - present} written, ${present} already present`,
  );
};

interface Count {
  verb: string;
  scope: Scope;
  done: number;
  others?: Partial<Record<Exclude<OutcomeKind, "landed">, number>>;
}

export const countLine = ({ verb, scope, done, others = {} }: Count): string => {
  const left = LEFT_OUT.map((kind) => [kind, others[kind] ?? 0] as const).filter(
    ([, count]) => count > 0,
  );
  const total = done + left.reduce((sum, [, count]) => sum + count, 0);
  const counted = left.length > 0 ? `${done} of ${plural(total, "skill")}` : plural(done, "skill");
  return [
    done === 0 ? `Nothing ${verb.toLowerCase()}.` : `${verb} ${counted} (${scope}).`,
    ...(left.length > 0
      ? [`${left.map(([kind, count]) => `${count} ${HEADINGS[kind].count}`).join(", ")}.`]
      : []),
  ].join(" ");
};

export const withCommitHint = (line: string, scope: Scope, lockfileChanged: boolean): string =>
  lockfileChanged && scope === "project" ? `${line} Commit niksi-lock.json.` : line;

const lastLine = (report: RunReport): string =>
  withCommitHint(
    countLine({
      verb: report.verb,
      scope: report.scope,
      done: outcomesOf(report, "landed").length,
      others: Object.fromEntries(LEFT_OUT.map((kind) => [kind, outcomesOf(report, kind).length])),
    }),
    report.scope,
    report.lockfileChanged,
  );

export const printRecap = (report: RunReport): void => {
  for (const kind of LEFT_OUT) {
    const { title, log: write } = HEADINGS[kind];
    printGroup(title, outcomesOf(report, kind), write);
  }
  printGroup(
    `${report.verb} with findings`,
    outcomesOf(report, "landed").filter((skill) => hasFindings(skill.findings)),
    log.warn,
  );
  if (report.fold === "counts") printCounts(report);
  else printLanded(report);
  outro(lastLine(report));
};
