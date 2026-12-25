import type { LockEntry } from "../core/install/lockfile.ts";
import type { SkillFile } from "../core/skill/files.ts";
import { integrityOf } from "../core/skill/integrity.ts";
import { PROJECT_CONFIG_NAME } from "../core/project-config.ts";
import {
  criticalRules,
  deniedWarn,
  markAccepted,
  runScanners,
  type Finding,
  type Severity,
} from "../core/scan/index.ts";
import { newFindings } from "../core/scan/new-findings.ts";
import { ask, type Decisions } from "./decisions.ts";
import { READ_CHANGES, type PagedSkill } from "./pager.ts";
import { renderPlan, type Plan } from "./plan.ts";
import { isInteractive, requireTTY } from "./prompt.ts";
import { log, note } from "./log.ts";
import {
  logBySeverity,
  logError,
  logFindings,
  logWarn,
  renderFiles,
  reviewWarn,
} from "./report.ts";
import {
  renderFrontmatter,
  renderSkillChange,
  renderSkillReview,
  type SkillChange,
} from "./skill-review.ts";
import { joinText, safe, skillName, type Printable, type SafeText } from "./style.ts";
import { plural } from "../core/plural.ts";
import type { RunReport } from "../core/run-report.ts";

export interface ReviewOptions {
  yes?: boolean;
  dangerousSkipCriticalApproval?: boolean;
  denyWarn?: boolean | undefined;
  verbose?: boolean | undefined;
  // The run writes a report, which holds the diffs.
  writesReport?: boolean;
}

type Unscanned = Omit<PagedSkill, "findings">;

// What an update replaces: the recorded entry, and the files on disk when they can be read.
export interface InstalledCopy {
  entry: Pick<LockEntry, "integrity" | "review">;
  files: SkillFile[] | undefined;
}

interface Reviewable extends Unscanned {
  warnings?: string[];
  change?: SkillChange;
  installed?: InstalledCopy;
}

interface Scan {
  // What the gate asks about: for an update, only matches the installed copy did not have.
  findings: Finding[];
  unchanged: Finding[];
}

export interface ApprovedReview<T> extends Scan {
  item: T;
  outcome: "approved";
  // The rules that the lockfile entry records as accepted for this content.
  acceptedRules: string[];
}

interface StoppedReview<T> extends Scan {
  item: T;
  outcome: "declined" | "blocked";
}

type SkillReview<T> = ApprovedReview<T> | StoppedReview<T>;

// Only the content the lockfile records passed the gate, so an edited or missing copy is no baseline.
const baselineOf = ({ entry, files }: InstalledCopy): SkillFile[] | undefined =>
  files && integrityOf(files) === entry.integrity ? files : undefined;

const scanEntry = ({ name, files, installed }: Reviewable): Scan => {
  if (!installed) return { findings: runScanners({ name, files }), unchanged: [] };
  const compared = newFindings(baselineOf(installed), { name, files });
  return {
    findings: compared.findings,
    unchanged: markAccepted(compared.unchanged, installed.entry.review?.acceptedRules ?? []),
  };
};

// An accepted rule carries over while all its matches are unchanged. A new match was asked about again.
const acceptedRulesOf = ({ findings, unchanged }: Scan): string[] =>
  criticalRules([...findings, ...unchanged.filter(({ accepted }) => accepted)]);

const renderNote = (files: SkillFile[]): SafeText => {
  const frontmatter = renderFrontmatter(files);
  return joinText(
    [...frontmatter, ...(frontmatter.length > 0 ? [""] : []), renderFiles(files)],
    "\n",
  );
};

// Without --yes a run asks at least for the confirmation.
const asksAbout = (findings: Finding[], options: ReviewOptions): boolean =>
  !options.yes || stopsOn(findings, options) !== null;

const howToReadMasked = (findings: Finding[], options: ReviewOptions): string => {
  if (!asksAbout(findings, options))
    return "Read new text in the installed files, and removed text in the source.";
  return isInteractive()
    ? `Choose ${READ_CHANGES} to read it.`
    : "Run nik update in a terminal to read it.";
};

const howToRead = (findings: Finding[], options: ReviewOptions): string => {
  if (asksAbout(findings, options) && isInteractive()) {
    return `Choose ${READ_CHANGES} to read the diff.`;
  }
  // Without --yes, a run with no terminal stops at the confirmation and writes no report.
  if (!options.yes) return "Run nik update in a terminal to read the diff.";
  return options.writesReport
    ? "Read the diff in the report."
    : "Next time, pass --report <file> to save the diff.";
};

const showSkill = (entry: Reviewable, scan: Scan, options: ReviewOptions): void => {
  const { verbose } = options;
  const { name, files, change } = entry;
  const { findings, unchanged } = scan;
  if (verbose) note(renderNote(files), safe`${skillName(name)}: ${plural(files.length, "file")}`);
  for (const warning of entry.warnings ?? []) logWarn(safe`${warning}`);
  if (change) {
    const shown = {
      verbose,
      unchanged,
      howToRead: howToRead(findings, options),
      howToReadMasked: howToReadMasked(findings, options),
    };
    logBySeverity(renderSkillChange(name, change, findings, shown), findings);
  } else if (verbose) logFindings(name, findings);
  else logBySeverity(renderSkillReview(entry, findings), findings);
};

const RANK: Record<Severity, number> = { info: 0, warn: 1, critical: 2 };

const worst = (findings: Finding[], denyWarn: boolean | undefined): number =>
  findings.reduce((most, finding) => Math.max(most, RANK[gatesAs(finding, denyWarn)]), 0);

// The reviews come back in the order the person saw them, the worst skill last.
export const reviewSkills = async <T extends Reviewable>(
  selection: T[],
  options: ReviewOptions,
  decisions: Decisions,
): Promise<SkillReview<T>[]> => {
  const scanned = selection.map((item) => ({ item, scan: scanEntry(item) }));
  // Array.prototype.toSorted is stable, so skills of one rank keep their source order.
  const reviewed = scanned.toSorted(
    (a, b) => worst(a.scan.findings, options.denyWarn) - worst(b.scan.findings, options.denyWarn),
  );
  const reviews: SkillReview<T>[] = [];
  for (const { item, scan } of reviewed) {
    showSkill(item, scan, options);
    const outcome = await reviewSkill(item, scan.findings, options, decisions);
    if (outcome === "approved") {
      reviews.push({ item, outcome, ...scan, acceptedRules: acceptedRulesOf(scan) });
    } else {
      reviews.push({ item, outcome, ...scan });
      const write = outcome === "blocked" ? reviewWarn : log.info;
      write(safe`${skillName(item.name)}: ${outcome}`);
    }
  }
  return reviews;
};

type Stop = Exclude<Severity, "info">;

const gatesAs = (finding: Finding, denyWarn: boolean | undefined): Severity =>
  deniedWarn(finding, denyWarn) ? "critical" : finding.severity;

export const stopsOn = (findings: Finding[], options: ReviewOptions): Stop | null => {
  const gated = findings.map((finding) => gatesAs(finding, options.denyWarn));
  if (!options.dangerousSkipCriticalApproval && gated.includes("critical")) return "critical";
  if (!options.yes && gated.includes("warn")) return "warn";
  return null;
};

const blockedMessage = (name: string, stopping: Finding[]): SafeText =>
  stopping.some((finding) => finding.severity === "critical")
    ? safe`${skillName(name)}: review critical findings in a terminal.`
    : safe`${skillName(name)}: review warn findings in a terminal. ${PROJECT_CONFIG_NAME} sets policy.denyWarn.`;

const reviewSkill = async (
  entry: Unscanned,
  findings: Finding[],
  options: ReviewOptions,
  decisions: Decisions,
): Promise<SkillReview<Unscanned>["outcome"]> => {
  const stop = stopsOn(findings, options);
  if (!stop) return "approved";
  // One question approves the whole skill, so it counts every warn and critical finding.
  const stopping = findings.filter((finding) => finding.severity !== "info");
  if (!isInteractive()) {
    if (stop === "warn") return "approved";
    logError(blockedMessage(entry.name, stopping));
    return "blocked";
  }
  return (await decisions.approve({ ...entry, findings }, stop, stopping))
    ? "approved"
    : "declined";
};

// Collisions and the cooldown inform the write, so they print even when --yes skips the plan.
const printPlan = (plan: Plan, yes: boolean | undefined): void => {
  for (const collision of plan.collisions ?? []) reviewWarn(collision);
  if (!yes) log.message(renderPlan(plan));
  else if (plan.cooldown !== undefined) log.info(plan.cooldown);
};

export const confirmWrite = (
  message: Printable,
  reviewed: PagedSkill[],
  options: { yes?: boolean | undefined; command: string; plan?: Plan; report: RunReport },
): Promise<boolean> => {
  if (options.plan) printPlan(options.plan, options.yes);
  if (options.yes) return Promise.resolve(true);
  requireTTY(`nik ${options.command} needs confirmation`, "Pass -y to proceed.", options.report);
  return ask(message, true, reviewed);
};
