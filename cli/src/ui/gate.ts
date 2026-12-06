import * as p from "@clack/prompts";
import type { SkillFile } from "../core/skill/files.ts";
import { PROJECT_CONFIG_NAME } from "../core/project-config.ts";
import {
  CRITICAL_EXIT,
  deniedWarn,
  markAccepted,
  runScanners,
  type Finding,
  type Severity,
} from "../core/scan/index.ts";
import { newFindings } from "../core/scan/new-findings.ts";
import { ask, type Decisions } from "./decisions.ts";
import type { PagedSkill } from "./pager.ts";
import { renderPlan, type Plan } from "./plan.ts";
import { isInteractive, requireTTY } from "./prompt.ts";
import { log } from "./log.ts";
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
import { escapeControl, skillName } from "./style.ts";
import { plural } from "../core/plural.ts";

type GateOutcome = "pass" | "declined" | "blocked";

export interface ReviewOptions {
  yes?: boolean;
  dangerousSkipCriticalApproval?: boolean;
  denyWarn?: boolean | undefined;
  verbose?: boolean | undefined;
}

type Unscanned = Omit<PagedSkill, "findings">;

// The copy an update replaces. With no files, there is no trusted copy and every match is new.
export interface InstalledCopy {
  files: SkillFile[] | undefined;
  acceptedRules: readonly string[];
}

interface Reviewable extends Unscanned {
  warnings?: string[];
  change?: SkillChange;
  installed?: InstalledCopy;
}

interface GateResult<T> {
  approved: T[];
  declined: T[];
  blocked: T[];
  // What the gate asked about: for an update, only matches the installed copy did not have.
  findings: Map<string, Finding[]>;
  unchanged: Map<string, Finding[]>;
}

interface Scan {
  findings: Finding[];
  unchanged: Finding[];
}

const scanEntry = ({ name, files, installed }: Reviewable): Scan => {
  if (!installed) return { findings: runScanners({ name, files }), unchanged: [] };
  const compared = newFindings(installed.files, { name, files });
  return {
    findings: compared.findings,
    unchanged: markAccepted(compared.unchanged, installed.acceptedRules),
  };
};

const renderNote = (files: SkillFile[]): string => {
  const frontmatter = renderFrontmatter(files);
  return [...frontmatter, ...(frontmatter.length > 0 ? [""] : []), renderFiles(files)].join("\n");
};

const showSkill = (entry: Reviewable, scan: Scan, verbose: boolean | undefined): void => {
  const { name, files, change } = entry;
  const { findings, unchanged } = scan;
  if (verbose) p.note(renderNote(files), `${skillName(name)}: ${plural(files.length, "file")}`);
  for (const warning of entry.warnings ?? []) logWarn(escapeControl(warning));
  if (change) {
    logBySeverity(renderSkillChange(name, change, findings, { verbose, unchanged }), findings);
  } else if (verbose) logFindings(name, findings);
  else logBySeverity(renderSkillReview(entry, findings), findings);
};

const RANK: Record<Severity, number> = { info: 0, warn: 1, critical: 2 };

const worst = (findings: Finding[], denyWarn: boolean | undefined): number =>
  findings.reduce((most, finding) => Math.max(most, RANK[gatesAs(finding, denyWarn)]), 0);

export const reviewSkills = async <T extends Reviewable>(
  selection: T[],
  options: ReviewOptions,
  decisions: Decisions,
): Promise<GateResult<T>> => {
  const result: GateResult<T> = {
    approved: [],
    declined: [],
    blocked: [],
    findings: new Map(),
    unchanged: new Map(),
  };
  const scanned = selection.map((entry) => ({ entry, scan: scanEntry(entry) }));
  // Array.prototype.toSorted is stable, so skills of one rank keep their source order.
  const reviewed = scanned.toSorted(
    (a, b) => worst(a.scan.findings, options.denyWarn) - worst(b.scan.findings, options.denyWarn),
  );
  for (const { entry, scan } of reviewed) {
    const { findings } = scan;
    result.findings.set(entry.name, findings);
    result.unchanged.set(entry.name, scan.unchanged);
    showSkill(entry, scan, options.verbose);
    const outcome = await reviewSkill(entry, findings, options, decisions);
    if (outcome === "pass") {
      result.approved.push(entry);
    } else {
      result[outcome].push(entry);
      const write = outcome === "blocked" ? reviewWarn : log.info;
      write(`${skillName(entry.name)}: ${outcome}`);
    }
  }
  return result;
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

const blockedMessage = (name: string, stopping: Finding[]): string =>
  stopping.some((finding) => finding.severity === "critical")
    ? `${skillName(name)}: review critical findings in a terminal.`
    : `${skillName(name)}: review warn findings in a terminal. ${PROJECT_CONFIG_NAME} sets policy.denyWarn.`;

const reviewSkill = async (
  entry: Unscanned,
  findings: Finding[],
  options: ReviewOptions,
  decisions: Decisions,
): Promise<GateOutcome> => {
  const stop = stopsOn(findings, options);
  if (!stop) return "pass";
  // One question approves the whole skill, so it counts every warn and critical finding.
  const stopping = findings.filter((finding) => finding.severity !== "info");
  if (!isInteractive()) {
    if (stop === "warn") return "pass";
    logError(blockedMessage(entry.name, stopping));
    process.exitCode = CRITICAL_EXIT;
    return "blocked";
  }
  return (await decisions.approve({ ...entry, findings }, stop, stopping)) ? "pass" : "declined";
};

// Collisions and the cooldown inform the write, so they print even when --yes skips the plan.
const printPlan = (plan: Plan, yes: boolean | undefined): void => {
  for (const collision of plan.collisions ?? []) reviewWarn(collision);
  if (!yes) log.message(renderPlan(plan));
  else if (plan.cooldown !== undefined) log.info(plan.cooldown);
};

export const confirmWrite = (
  message: string,
  reviewed: PagedSkill[],
  options: { yes?: boolean | undefined; command: string; plan?: Plan },
): Promise<boolean> => {
  if (options.plan) printPlan(options.plan, options.yes);
  if (options.yes) return Promise.resolve(true);
  requireTTY(`nik ${options.command} needs confirmation`, "Pass -y to proceed.");
  return ask(message, true, reviewed);
};
