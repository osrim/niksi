import type { GoneSkill } from "./gone.ts";
import type { FilePatch } from "./patch.ts";
import type { Scope } from "./paths.ts";
import type { Leftover } from "./install/leftovers.ts";
import { CRITICAL_EXIT, type Finding } from "./scan/index.ts";
import type { CompareLink } from "./source/compare-link.ts";
import type { Labelled } from "./source/revision.ts";

// What an update wrote: no stat means the revision moved without file changes.
export interface Change {
  from: Labelled;
  to: Labelled;
  stat?: string;
  patch?: FilePatch[];
  compare?: CompareLink | undefined;
  // A newer release that still waits for the cooldown, and the seconds until it is due.
  newer?: { to: Labelled; dueIn: number };
}

// `unchanged` counts an update's warn and critical findings that the installed copy already had.
export type Blocked =
  | {
      kind: "blocked";
      name: string;
      findings: Finding[];
      retry: string;
      change?: Change;
      unchanged?: number;
    }
  | { kind: "blocked"; name: string; reason: string; remedy: string; source: string };

// A check that stops a skill before selection. A requested one fails the run.
export type StoppedCheck =
  | { kind: "unreachable"; name: string; error: string; requested: boolean }
  | ({ kind: "gone"; requested: boolean } & GoneSkill)
  | {
      kind: "rewritten";
      name: string;
      pinnedAs: string;
      expected: Labelled;
      actual: Labelled;
      requested: boolean;
    };

// A reviewed skill that waits for the write confirmation, or got a no there.
export interface NotConfirmed {
  kind: "not-confirmed";
  name: string;
  findings: Finding[];
  unchanged?: number;
}

// A skill the run left alone. The recap does not count it, the update report lists it.
export type LeftAlone =
  | NotConfirmed
  | { kind: "not-selected" | "disabled"; name: string }
  // `add` left it out: the scope has it in a way that this run does not replace.
  | { kind: "held"; name: string }
  | { kind: "up-to-date"; name: string }
  | { kind: "pinned"; name: string; from: Labelled; to: Labelled };

export type SkillOutcome =
  | {
      kind: "landed";
      name: string;
      label: string;
      findings: Finding[];
      change?: Change;
      unchanged?: number;
      // Set when the skill was already on disk with its recorded content before the run.
      alreadyPresent?: boolean;
      // The revisions `install` moved an unedited skill between, as in `v1.0.0 → v1.1.0`.
      range?: string;
    }
  | { kind: "declined"; name: string; findings: Finding[]; unchanged?: number }
  | { kind: "waiting"; name: string; to: Labelled; age: number }
  | { kind: "kept"; name: string }
  | { kind: "failed"; name: string; error: string }
  | Blocked
  | StoppedCheck
  | LeftAlone;

export type OutcomeKind = SkillOutcome["kind"];

// The revision that niksi-lock.json recorded before the run, and the one the run would install.
export interface Revisions {
  from?: Labelled;
  to?: Labelled;
}

export interface RunReport {
  verb: string;
  scope: Scope;
  skills: SkillOutcome[];
  lockfileChanged: boolean;
  // By skill name, for --json.
  revisions?: Map<string, Revisions>;
  // The project policy fails a warn finding like a critical one.
  denyWarn?: boolean | undefined;
  // How plain successes print: a line of names per revision, or one line of counts.
  fold?: "names" | "counts";
  // Skills on disk that the lockfile dropped or disabled. One that `install` could not remove is a
  // failed skill too.
  leftovers?: Leftover[];
  // Why `update` could not write its --report file. It fails the run, and no skill counts for it.
  reportFileError?: string;
}

export type RecapGroup = "landed" | "declined" | "waiting" | "kept" | "failed" | "blocked";

// Worst last, the order the recap and its last line use.
export const LEFT_OUT: Exclude<RecapGroup, "landed">[] = [
  "declined",
  "waiting",
  "kept",
  "failed",
  "blocked",
];

export const groupOf = (skill: SkillOutcome): RecapGroup | null => {
  switch (skill.kind) {
    case "landed":
    case "declined":
    case "waiting":
    case "kept":
    case "failed":
    case "blocked":
      return skill.kind;
    case "unreachable":
    case "gone":
    case "rewritten":
      return skill.requested ? "failed" : null;
    default:
      return null;
  }
};

export const inGroup = (report: RunReport, group: RecapGroup): SkillOutcome[] =>
  report.skills.filter((skill) => groupOf(skill) === group);

export const outcomesOf = <K extends OutcomeKind>(
  report: RunReport,
  kind: K,
): Extract<SkillOutcome, { kind: K }>[] =>
  report.skills.filter((skill): skill is Extract<SkillOutcome, { kind: K }> => skill.kind === kind);

// The recap counts only the skills the run tried to land.
export const hasRecap = (report: RunReport): boolean =>
  report.skills.some((skill) => groupOf(skill) !== null);

const GROUP_EXIT: Record<RecapGroup, number> = {
  landed: 0,
  declined: 0,
  waiting: 0,
  kept: 1,
  failed: 1,
  blocked: CRITICAL_EXIT,
};

export const exitCodeOf = (report: RunReport): number =>
  report.skills.reduce(
    (worst, skill) => {
      const group = groupOf(skill);
      return group === null ? worst : Math.max(worst, GROUP_EXIT[group]);
    },
    report.reportFileError === undefined ? 0 : 1,
  );

// The code of a run that stops at a prompt with no terminal to ask in.
export const noTerminalExitCode = (report?: RunReport): number =>
  report && exitCodeOf(report) === CRITICAL_EXIT ? CRITICAL_EXIT : 2;
