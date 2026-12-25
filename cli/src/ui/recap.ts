import type { Scope } from "../core/paths.ts";
import {
  exitCodeOf,
  hasRecap,
  inGroup,
  LEFT_OUT,
  outcomesOf,
  type Blocked,
  type RunReport,
  type SkillOutcome,
  type StoppedCheck,
} from "../core/run-report.ts";
import { displayPath } from "../core/install/link.ts";
import type { Leftover } from "../core/install/leftovers.ts";
import type { Finding } from "../core/scan/index.ts";
import { shownPlace } from "../core/scan/redact.ts";
import { describeWaiting } from "../core/source/release-age.ts";
import { displayLabel } from "../core/source/revision.ts";
import { outro } from "./prompt.ts";
import { plural } from "../core/plural.ts";
import {
  bold,
  dim,
  joinText,
  safe,
  skillName,
  wrapItems,
  type Printable,
  type SafeText,
} from "./style.ts";
import { log } from "./log.ts";
import { goneReason } from "./status.ts";

const INDENT = "  ";

const worstOf = (findings: Finding[]): Finding[] => {
  const critical = findings.filter((finding) => finding.severity === "critical");
  return critical.length > 0 ? critical : findings.filter((finding) => finding.severity === "warn");
};

const where = (finding: Finding): string => {
  const place = shownPlace(finding);
  return place && ` at ${place}`;
};

const hasFindings = (findings: Finding[]): boolean => worstOf(findings).length > 0;

const describeFindings = (findings: Finding[]): string => {
  const worst = worstOf(findings);
  const first = worst[0];
  if (!first) return "no findings";
  return `${plural(worst.length, `${first.severity} finding`)}, ${first.rule}${where(first)}`;
};

const firstLine = (text: string): string => text.split("\n")[0] ?? "";

const describeBlocked = (skill: Blocked): SafeText[] => {
  const name = skillName(skill.name);
  if ("retry" in skill) {
    return [
      safe`${name}: ${describeFindings(skill.findings)}`,
      safe`${INDENT}Run in a terminal: ${dim(skill.retry)}`,
    ];
  }
  return [safe`${name}: ${skill.reason}`, safe`${INDENT}${skill.remedy}`];
};

const describeCheck = (skill: StoppedCheck): Printable => {
  switch (skill.kind) {
    case "unreachable":
      return `no upstream: ${firstLine(skill.error)}`;
    case "gone":
      return goneReason(skill);
    case "rewritten":
      return `pinned ref ${skill.pinnedAs} was rewritten`;
  }
};

const describe = (skill: SkillOutcome): SafeText[] => {
  const name = skillName(skill.name);
  switch (skill.kind) {
    case "landed":
    case "declined":
      return [safe`${name}: ${describeFindings(skill.findings)}`];
    case "blocked":
      return describeBlocked(skill);
    case "kept":
      return [safe`${name}: modified since install`];
    case "failed":
      return [safe`${name}: ${firstLine(skill.error)}`];
    case "waiting":
      return [safe`${name}: ${describeWaiting(displayLabel(skill.to), skill.age)}`];
    case "unreachable":
    case "gone":
    case "rewritten":
      return [safe`${name}: ${describeCheck(skill)}`];
    default:
      return [];
  }
};

type Log = (message: Printable) => void;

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
    joinText(
      [
        bold(`${title} (${skills.length})`),
        ...skills.flatMap(describe).map((line) => safe`${INDENT}${line}`),
      ],
      "\n",
    ),
  );
};

type Landed = Extract<SkillOutcome, { kind: "landed" }>;

// An add names one revision, an update names its range, and a local source has no label.
const headOf = (verb: string, { label, change }: Landed): string => {
  const moved = change !== undefined && change.stat === undefined ? ", no file changes" : "";
  if (label === "") return `${verb}${moved}:`;
  return `${verb} ${change ? "" : "@ "}${label}${moved}:`;
};

const printLanded = (report: RunReport): void => {
  const landed = outcomesOf(report, "landed");
  for (const [head, group] of Map.groupBy(landed, (skill) => headOf(report.verb, skill))) {
    log.success(
      wrapItems(
        head,
        group.map((skill) => skillName(skill.name)),
      ),
    );
  }
};

const printCounts = (report: RunReport): void => {
  const landed = outcomesOf(report, "landed");
  if (landed.length === 0) return;
  const present = landed.filter((skill) => skill.alreadyPresent).length;
  const ranges = Map.groupBy(
    landed.filter((skill) => skill.range !== undefined),
    (skill) => skill.range!,
  );
  log.success(
    joinText(
      [
        `${plural(landed.length, "skill")} in place: ${landed.length - present} written, ${present} already present`,
        ...[...ranges].map(([range, group]) =>
          wrapItems(
            `${INDENT}${range}:`,
            group.map((skill) => skillName(skill.name)),
          ),
        ),
      ],
      "\n",
    ),
  );
};

type KeptLeftover = Extract<Leftover, { paths: string[] }>;

const KEPT_LEFTOVER = {
  copied: { noun: "copied skill", why: "Delete it yourself if you do not need it" },
  edited: { noun: "edited skill", why: "Delete it yourself if you do not need the edits" },
  "not-created": {
    noun: "skill",
    why: "niksi has no record of creating it. Delete it yourself if you do not need it",
  },
  linked: {
    noun: "skill",
    why: "niksi has no record of making these links to it. Delete them if you do not need the skill, and run `nik install` again",
  },
  "only-copy": {
    noun: "skill",
    why: "There is no other source for it, so this is the only copy. Delete it yourself if you do not need it",
  },
  needed: { noun: "skill", why: "These skills need files in its folder" },
  interrupted: {
    noun: "skill",
    why: "An interrupted run left its files here. Move them back or delete them",
  },
} as const;

const printLeftovers = (leftovers: Leftover[]): void => {
  for (const disabled of [false, true]) {
    const which = `that niksi-lock.json ${disabled ? "disables" : "no longer has"}:`;
    const group = leftovers.filter((skill) => skill.disabled === disabled);
    const line = (verb: string, noun: string, skills: Leftover[]): SafeText =>
      wrapItems(
        `${verb} ${plural(skills.length, noun)} ${which}`,
        skills.map(({ name }) => skillName(name)),
      );
    const removed = group.filter(({ kind }) => kind === "removed");
    if (removed.length > 0) log.info(line("Removed", "skill", removed));
    for (const kind of Object.keys(KEPT_LEFTOVER) as KeptLeftover["kind"][]) {
      const kept = group.filter((skill): skill is KeptLeftover => skill.kind === kind);
      if (kept.length === 0) continue;
      const { noun, why } = KEPT_LEFTOVER[kind];
      const paths = kept.flatMap((skill) => skill.paths).map(displayPath);
      log.info(safe`${line("Kept", noun, kept)}\n${why}: ${joinText(paths)}`);
    }
  }
};

interface Count {
  verb: string;
  scope: Scope;
  done: number;
  others?: Partial<Record<(typeof LEFT_OUT)[number], number>>;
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

export const withCommitHint = (
  line: Printable,
  scope: Scope,
  lockfileChanged: boolean,
): Printable =>
  lockfileChanged && scope === "project" ? safe`${line} Commit niksi-lock.json.` : line;

const withReportNote = (line: Printable, report: RunReport): Printable =>
  report.reportFileFailed ? safe`${line} Could not write the report.` : line;

const lastLine = (report: RunReport): Printable =>
  withCommitHint(
    withReportNote(
      countLine({
        verb: report.verb,
        scope: report.scope,
        done: inGroup(report, "landed").length,
        others: Object.fromEntries(LEFT_OUT.map((kind) => [kind, inGroup(report, kind).length])),
      }),
      report,
    ),
    report.scope,
    report.lockfileChanged,
  );

// The one place that sets the exit code of a run with a report.
const endRun = (report: RunReport, line: Printable): void => {
  process.exitCode = exitCodeOf(report);
  outro(line);
};

export const printRecap = (report: RunReport, hint?: Printable): void => {
  for (const kind of LEFT_OUT) {
    const { title, log: write } = HEADINGS[kind];
    printGroup(title, inGroup(report, kind), write);
  }
  printGroup(
    `${report.verb} with findings`,
    outcomesOf(report, "landed").filter((skill) => hasFindings(skill.findings)),
    log.warn,
  );
  if (report.fold === "counts") printCounts(report);
  else printLanded(report);
  printLeftovers(report.leftovers ?? []);
  if (hint !== undefined) log.info(hint);
  endRun(report, lastLine(report));
};

// A run that tried to land no skill ends with its no-op message instead.
export const finishRun = (report: RunReport, noop: Printable): void => {
  if (hasRecap(report)) {
    printRecap(report);
    return;
  }
  printLeftovers(report.leftovers ?? []);
  endRun(report, withReportNote(noop, report));
};
