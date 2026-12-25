import { stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { applySkill, type Applied, type Destination } from "../core/install/apply.ts";
import {
  filterLock,
  loadLock,
  splitDisabled,
  type LoadedLockfile,
  type Lockfile,
} from "../core/install/lockfile.ts";
import {
  editedSkills,
  installedPath,
  installedSkills,
  updateDestination,
  type InstalledSkill,
} from "../core/install/destination.ts";
import { tildify, type Scope } from "../core/paths.ts";
import type { Finding } from "../core/scan/index.ts";
import { readDirFiles, type SkillFile } from "../core/skill/files.ts";
import { integrityOf } from "../core/skill/integrity.ts";
import { IntegrityError } from "../core/install/store.ts";
import { compareLink } from "../core/source/compare-link.ts";
import type { Changes } from "../core/source/index.ts";
import { goneSkills, removeCommand, type GoneSkill } from "../core/gone.ts";
import { nikCommand } from "../core/shell-word.ts";
import { minReleaseAge, unixNow, type Cooldown } from "../core/source/release-age.ts";
import { policyViolations, type PolicyViolation } from "../core/policy.ts";
import {
  PROJECT_CONFIG_NAME,
  readProjectConfig,
  type ProjectPolicy,
} from "../core/project-config.ts";
import type { Change, RunReport, SkillOutcome } from "../core/run-report.ts";
import {
  describeSelector,
  parseSourceSelector,
  selectsSource,
  type SourceSelector,
} from "../core/source/selector.ts";
import type { SkillRead } from "../core/source/index.ts";
import { resolveScope, scopeFlag, type ScopeOptions } from "../core/install/scope.ts";
import {
  computeVerdicts,
  holdsBack,
  requestedNames,
  selectUpdates,
  type MovedVerdict,
  type OutdatedVerdict,
  type UpdatableVerdict,
  type UpdateVerdict,
} from "../core/source/upstream.ts";
import { recordVerdicts, renderUpdateReport } from "../core/update-report.ts";
import { usageError } from "../core/usage.ts";
import { checkExitCode, checkedSkill } from "../core/verdicts.ts";
import { readOtherScopeLock, reportUpdateDeps, type UpdatedFiles } from "../ui/deps.ts";
import {
  land,
  readBySource,
  reportRestoreError,
  restoreErrorText,
  type Landed,
  type WantedSkill,
} from "../ui/flow.ts";
import { reviewDecisions } from "../ui/decisions.ts";
import { confirmWrite, reviewSkills, type InstalledCopy, type ReviewOptions } from "../ui/gate.ts";
import { findingsOf as bySeverity } from "../ui/plan.ts";
import type { CommandHelp } from "../ui/help.ts";
import { pickUpdates } from "../ui/pick.ts";
import { fail, intro, outro, noteInFrame, withSpinner } from "../ui/prompt.ts";
import { finishRun, printRecap } from "../ui/recap.ts";
import { logError, logInfo, logSkillError } from "../ui/report.ts";
import {
  changeLabel,
  checkSummary,
  emptyScopeMessage,
  logSourceBlocked,
  reportDisabled,
  reportModified,
  reportOutdated,
  reportVerdicts,
  reportWaiting,
  revisionRange,
} from "../ui/status.ts";
import { block, dim, joinText, safe, skillName, wrapItems, type Printable } from "../ui/style.ts";
import { plural } from "../core/plural.ts";
import { log } from "../ui/log.ts";

export const help: CommandHelp = {
  description:
    "Check upstream, review changes, and update selected skills. Name pinned skills to update them. --check only shows which skills have updates: it never asks, installs and records nothing, and exits 1 when a skill is not up to date.",
  examples: [
    "$ nik update",
    "$ nik update --check",
    "$ nik update --check --json",
    "$ nik up grilling prototype",
    "$ nik update --all -y",
    "$ nik update --source local -y",
    "$ nik update --all -y --min-release-age 7",
    "$ nik update -g",
  ],
};

interface UpdateOptions extends ScopeOptions, ReviewOptions {
  all?: boolean;
  report?: unknown;
  source?: unknown;
  minReleaseAge?: unknown;
  check?: boolean;
  json?: boolean;
}

interface Selection {
  names: string[];
  source: SourceSelector | undefined;
  all: boolean;
  cooldown: Cooldown;
  policy: ProjectPolicy | undefined;
  loaded: LoadedLockfile;
}

export const run = async (names: string[], options: UpdateOptions): Promise<void> => {
  if (options.check) return runCheck(names, options);
  if (options.json) throw usageError("Pass --check with --json.");
  const source = sourceSelector(options.source, names);
  const reportPath = await reportTarget(options.report);
  const scope = resolveScope(options, noteInFrame) ?? "project";
  const { minimumReleaseAge, policy } = await readProjectConfig(scope);
  const days = minReleaseAge(options.minReleaseAge, minimumReleaseAge);
  const loaded = await loadLock(scope);
  intro("nik update");
  const report: RunReport = { verb: "Updated", scope, skills: [], lockfileChanged: false };
  const selection = {
    names,
    source,
    all: source !== undefined || (options.all ?? false),
    cooldown: { days, now: unixNow() },
    policy,
    loaded,
  };
  const noop = await updateScope(selection, { ...options, denyWarn: policy?.denyWarn }, report);
  if (reportPath) await writeReport(reportPath, report);
  if (noop === null) printRecap(report);
  else finishRun(report, noop);
};

const writeReport = async (path: string, report: RunReport): Promise<void> => {
  try {
    await writeFile(path, renderUpdateReport(report));
    log.info(safe`Wrote ${tildify(path)}`);
  } catch (cause) {
    logError(safe`Could not write the report: ${block((cause as Error).message)}`);
    report.reportFileFailed = true;
  }
};

const singleValue = (value: unknown, flag: string): string | undefined => {
  if (value === undefined) return undefined;
  // cac parses a numeric value as a number and a repeated option as an array.
  if (typeof value !== "string" && typeof value !== "number") {
    throw usageError(`Pass ${flag} once.`);
  }
  return String(value);
};

const sourceSelector = (value: unknown, names: string[]): SourceSelector | undefined => {
  const raw = singleValue(value, "--source");
  if (raw === undefined) return undefined;
  if (names.length > 0) throw usageError("Pass skill names or --source, not both.");
  return parseSourceSelector(raw);
};

const fromSource = (lock: Lockfile, source: SourceSelector | undefined): Lockfile => {
  if (!source) return lock;
  const scoped = filterLock(lock, (entry) => selectsSource(source, entry));
  if (Object.keys(scoped.skills).length === 0) {
    fail(safe`No recorded skill comes from ${describeSelector(source)}.`);
  }
  return scoped;
};

const reportTarget = async (value: unknown): Promise<string | undefined> => {
  const raw = singleValue(value, "--report");
  if (raw === undefined) return undefined;
  if (raw === "") throw usageError("Pass a file to --report.");
  const path = resolve(raw);
  if (!(await stat(dirname(path)).catch(() => null))?.isDirectory()) {
    throw usageError(`Report directory not found: ${tildify(dirname(path))}`);
  }
  if ((await stat(path).catch(() => null))?.isDirectory()) {
    throw usageError(`Pass a file to --report, not a directory: ${tildify(path)}`);
  }
  return path;
};

const updateScope = async (
  selection: Selection,
  options: UpdateOptions,
  report: RunReport,
): Promise<Printable | null> => {
  const { names, all, cooldown, loaded } = selection;
  const { scope } = report;
  const scoped = fromSource(loaded.lock, selection.source);
  if (Object.keys(scoped.skills).length === 0) return emptyScopeMessage(scope);
  const skills = checkedSkills(scoped, selection, report);
  if (skills.length === 0) return "Nothing to update.";

  const edited = await editedSkills(skills, scope);
  if (edited.size > 0) {
    reportModified(
      [...edited],
      safe`Updating one discards its edits. Run ${dim(`nik install${scopeFlag(scope)}`)} to restore it instead.`,
    );
  }

  const { verdicts, gone } = await checkUpstream(skills, loaded, () =>
    computeVerdicts(skills, names, cooldown),
  );
  const requested = requestedNames(skills, names, all) ?? [];
  recordVerdicts(report, requested, verdicts, gone);
  const { moved, outdated, upToDate } = reportVerdicts(verdicts, gone, scope);
  if (names.length > 0 && names.every((name) => upToDate.includes(name))) {
    return safe`${joinText(names.map(skillName))} ${names.length === 1 ? "is" : "are"} up to date.`;
  }
  const candidates: UpdatableVerdict[] = [...moved, ...outdated];
  if (candidates.length === 0) return "Nothing to update.";

  const { selected, asked } = await chooseUpdates(candidates, names, all, upToDate, report);
  if (selected.length === 0) {
    return asked && !report.skills.some(isSourceBlocked) ? "Nothing selected." : "Nothing updated.";
  }
  const prepared = await previewAndReview(
    selected,
    scope,
    { ...options, writesReport: options.report !== undefined },
    report,
  );
  if (prepared.length === 0) return "Nothing updated.";
  return writeUpdates(prepared, loaded, options, report);
};

interface Checked {
  verdicts: UpdateVerdict[];
  gone: Map<string, GoneSkill>;
}

const checkUpstream = (
  skills: InstalledSkill[],
  { lock, scope }: LoadedLockfile,
  check: () => Promise<UpdateVerdict[]>,
): Promise<Checked> =>
  withSpinner(
    `Checking upstream for ${plural(skills.length, "skill")}`,
    async () => {
      const verdicts = await check();
      return { verdicts, gone: await goneSkills(verdicts, installedSkills(lock), scope) };
    },
    () => "Checked upstream sources",
  );

const checkedSkills = (
  scoped: Lockfile,
  { names, policy }: Selection,
  report: RunReport,
): InstalledSkill[] => {
  const { scope } = report;
  const { enabled, disabled } = splitDisabled(scoped);
  const skills = installedSkills(enabled);
  const disabledNames = Object.keys(disabled.skills).toSorted();
  refuseDisabled(names, disabledNames, scope);
  refuseUnknown(names, skills);
  if (names.length === 0) {
    reportDisabled(disabledNames, scope);
    report.skills.push(...disabledNames.map((name) => ({ kind: "disabled" as const, name })));
  }
  const allowed = blockSources(skills, policy, report);
  return names.length === 0 ? allowed : allowed.filter(({ name }) => names.includes(name));
};

const isSourceBlocked = (skill: SkillOutcome): boolean =>
  skill.kind === "blocked" && "reason" in skill;

const blockSources = (
  skills: InstalledSkill[],
  policy: ProjectPolicy | undefined,
  report: RunReport,
): InstalledSkill[] => {
  const violations = policyViolations(policy, skills);
  if (violations.length === 0) return skills;
  for (const violation of violations) logSourceBlocked(violation, report.scope);
  for (const { name, reason } of violations) {
    report.skills.push({
      kind: "blocked",
      name,
      reason,
      remedy: `Remove it with ${removeCommand(name, report.scope)}, or allow its source in ${PROJECT_CONFIG_NAME}.`,
      source: skills.find((skill) => skill.name === name)?.source ?? "",
    });
  }
  const blocked = new Set(violations.map(({ name }) => name));
  return skills.filter(({ name }) => !blocked.has(name));
};

const refuseDisabled = (names: string[], disabledNames: string[], scope: Scope): void => {
  const named = names.filter((name) => disabledNames.includes(name));
  if (named.length === 0) return;
  fail(
    safe`${joinText(
      named.map((name) => safe`${skillName(name)}: disabled`),
      "\n",
    )}\nRun \`${nikCommand("enable", named, [scopeFlag(scope).trim()])}\` first.`,
  );
};

const refuseUnknown = (names: string[], skills: InstalledSkill[]): void => {
  const unknown = names.filter((name) => !skills.some((skill) => skill.name === name));
  if (unknown.length === 0) return;
  const installed = joinText(skills.map((skill) => skillName(skill.name)));
  fail(
    safe`Not installed: ${unknown.join(", ")}${skills.length > 0 ? safe`\nInstalled: ${installed}` : ""}`,
  );
};

const chooseUpdates = async (
  candidates: UpdatableVerdict[],
  names: string[],
  all: boolean,
  upToDate: string[],
  report: RunReport,
): Promise<{ selected: UpdatableVerdict[]; asked: boolean }> => {
  const selection = selectUpdates(candidates, names, all);
  for (const name of selection.skipped.filter((skipped) => upToDate.includes(skipped))) {
    log.info(safe`${skillName(name)}: up to date`);
  }

  let selected = selection.selected;
  if (selection.needsPrompt) {
    const picked = await pickUpdates(candidates, report);
    selected = selectUpdates(candidates, picked, false).selected;
  }
  const selectedNames = new Set(selected.map((verdict) => verdict.skill.name));
  for (const verdict of candidates) {
    if (selectedNames.has(verdict.skill.name)) continue;
    if (holdsBack(verdict, names)) recordWaiting(verdict, report);
    else {
      log.info(safe`${skillName(verdict.skill.name)}: update available, not selected`);
      report.skills.push({ kind: "not-selected", name: verdict.skill.name });
    }
  }
  return { selected, asked: selection.needsPrompt };
};

const recordWaiting = (verdict: UpdatableVerdict, report: RunReport): void => {
  reportWaiting(verdict, report.scope);
  report.skills.push({
    kind: "waiting",
    name: verdict.skill.name,
    to: verdict.upstream,
    age: verdict.age ?? 0,
  });
};

const writeUpdates = async (
  prepared: UpdateAction[],
  loaded: LoadedLockfile,
  options: UpdateOptions,
  report: RunReport,
): Promise<string | null> => {
  const { scope } = loaded;
  const approved = prepared.flatMap((item) => (item.kind === "update" ? [item] : []));
  await reportUpdateDeps(
    approved.map((item) => item.updated),
    loaded.lock,
    await readOtherScopeLock(scope),
    scope,
  );

  const reviewed = approved.map(({ updated: { verdict, files, diff }, findings }) => ({
    name: verdict.skill.name,
    files,
    diff,
    findings,
  }));
  const proceed = await confirmWrite(`Update ${plural(prepared.length, "skill")}?`, reviewed, {
    yes: options.yes,
    command: "update",
    plan: {
      count: prepared.length,
      where: `to update (${scope})`,
      ...bySeverity(reviewed),
      leftOut: report.skills.flatMap((skill) =>
        skill.kind === "declined" || skill.kind === "blocked"
          ? [{ name: skill.name, reason: skill.kind }]
          : [],
      ),
      notDone: "not updated",
    },
    report,
  });
  if (!proceed) {
    report.skills.push(
      ...prepared.map((item) => ({ kind: "not-confirmed" as const, name: updateName(item) })),
    );
    return "Nothing updated.";
  }

  const destinationOf = (skill: InstalledSkill): Promise<Destination> =>
    destinationFor(skill, scope, loaded.lock);
  const { lockfileChanged } = await landUpdates(prepared, destinationOf, loaded, report);
  report.lockfileChanged = lockfileChanged;
  return null;
};

type DestinationOf = (skill: InstalledSkill) => Promise<Destination>;

const destinationFor = async (
  skill: InstalledSkill,
  scope: Scope,
  lock: Lockfile,
): Promise<Destination> => {
  const { destination, defaulted } = await updateDestination(skill, scope, lock);
  if (defaulted && destination.kind === "link") {
    logInfo(safe`${skillName(skill.name)}: missing. Linking to ${destination.agents.join(", ")}.`);
  }
  return destination;
};

type ReadUpdate = UpdatedFiles & { diff: Changes };

interface PendingMove {
  verdict: MovedVerdict;
  files: SkillFile[];
}

type UpdateAction =
  | ({ kind: "moved" } & PendingMove)
  | {
      kind: "update";
      updated: ReadUpdate;
      findings: Finding[];
      unchanged: number;
      acceptedRules: string[];
    };

const updateName = (item: UpdateAction): string =>
  item.kind === "moved" ? item.verdict.skill.name : item.updated.verdict.skill.name;

const reportedChange = ({ verdict, diff }: ReadUpdate, integrity: string): Change => {
  const { skill, upstream } = verdict;
  return {
    from: skill,
    to: { ...upstream, integrity },
    stat: diff.stat,
    patch: diff.files,
    compare: compareLink(skill.source, skill.commit, upstream.commit),
  };
};

const landedOutcome = (item: UpdateAction, integrity: string): SkillOutcome => {
  const verdict = item.kind === "moved" ? item.verdict : item.updated.verdict;
  return {
    kind: "landed",
    name: verdict.skill.name,
    label: revisionRange(verdict),
    findings: item.kind === "moved" ? [] : item.findings,
    change:
      item.kind === "moved"
        ? { from: verdict.skill, to: { ...verdict.upstream, integrity } }
        : reportedChange(item.updated, integrity),
    ...(item.kind === "moved" ? {} : { unchanged: item.unchanged }),
  };
};

const landUpdates = (
  items: UpdateAction[],
  destinationOf: DestinationOf,
  loaded: LoadedLockfile,
  report: RunReport,
): Promise<Landed> =>
  land({
    items,
    name: updateName,
    apply: async (item) => {
      const applied =
        item.kind === "moved"
          ? await recordMoved(item, destinationOf)
          : await applyUpdate(item, destinationOf);
      report.skills.push(landedOutcome(item, applied.integrity));
      return applied;
    },
    onError: (item, error) => {
      const name = updateName(item);
      if (item.kind === "moved") {
        const { skill } = item.verdict;
        reportRestoreError(skill, loaded.scope, error);
        const text = restoreErrorText(skill, loaded.scope, error);
        report.skills.push({ kind: "failed", name, error: text });
        return;
      }
      logSkillError(name, error);
      report.skills.push({ kind: "failed", name, error: (error as Error).message });
    },
    spinner: (item) =>
      item.kind === "moved" ? safe`Recording ${skillName(item.verdict.skill.name)}` : null,
    scope: loaded.scope,
    lock: loaded,
  });

// The tree did not change, so the write must be the content the gate passed for this entry.
const recordMoved = async (
  { verdict, files }: PendingMove,
  destinationOf: DestinationOf,
): Promise<Applied> => {
  const { skill } = verdict;
  const destination = await destinationOf(skill);
  return applySkill(
    {
      name: skill.name,
      source: skill.source,
      path: skill.path,
      root: skill.root,
      revision: verdict.upstream,
      files: () => {
        const integrity = integrityOf(files);
        return integrity === skill.integrity
          ? Promise.resolve(files)
          : Promise.reject(new IntegrityError(skill.integrity, integrity));
      },
    },
    destination,
  );
};

const isMoved = (verdict: UpdatableVerdict): verdict is MovedVerdict => verdict.kind === "moved";

type PendingUpdate = ReadUpdate & { installed: InstalledCopy };

const pendingUpdate = async (
  verdict: OutdatedVerdict,
  files: SkillFile[],
  recorded: SkillRead | undefined,
  scope: Scope,
): Promise<PendingUpdate> => {
  const { skill } = verdict;
  const path = await installedPath(skill, scope);
  return {
    verdict,
    diff: await verdict.source.changes(recorded, files, path),
    files,
    installed: { entry: skill, files: await readDirFiles(path).catch(() => undefined) },
  };
};

// The upstream files, then those of the recorded commit when a diff needs them.
const wantedSkills = ({ kind, skill, source, upstream }: UpdatableVerdict): WantedSkill[] =>
  (kind === "outdated" && source.kind === "git" ? [upstream, skill] : [upstream]).map(
    ({ commit }) => ({ source, commit, path: skill.path }),
  );

interface ReadChanges {
  moved: PendingMove[];
  changed: PendingUpdate[];
  failed: { name: string; error: unknown }[];
}

const readChanges = (selected: UpdatableVerdict[], scope: Scope): Promise<ReadChanges> => {
  const reading = `Reading ${plural(selected.length, "skill")}`;
  return withSpinner(
    reading,
    async (show) => {
      const wanted = selected.map(wantedSkills);
      const contents = await readBySource(wanted.flat(), show);
      show(reading);
      const read: ReadChanges = { moved: [], changed: [], failed: [] };
      for (const [index, verdict] of selected.entries()) {
        const [upstream, recorded] = contents.splice(0, wanted[index]!.length);
        try {
          if (upstream instanceof Error) throw upstream;
          const files = upstream!;
          if (isMoved(verdict)) read.moved.push({ verdict, files });
          else read.changed.push(await pendingUpdate(verdict, files, recorded, scope));
        } catch (error) {
          read.failed.push({ name: verdict.skill.name, error });
        }
      }
      return read;
    },
    ({ failed }) => {
      const all = plural(selected.length, "skill");
      if (failed.length === selected.length) return null;
      return failed.length === 0
        ? `Read ${all}`
        : `Read ${selected.length - failed.length} of ${all}`;
    },
  );
};

const previewAndReview = async (
  selected: UpdatableVerdict[],
  scope: Scope,
  options: ReviewOptions,
  report: RunReport,
): Promise<UpdateAction[]> => {
  const { moved, changed, failed } = await readChanges(selected, scope);
  for (const { name, error } of failed) {
    logSkillError(name, error);
    report.skills.push({ kind: "failed", name, error: (error as Error).message });
  }
  if (moved.length > 0) {
    log.info(
      wrapItems(
        "No file changes:",
        moved.map(({ verdict }) => skillName(verdict.skill.name)),
      ),
    );
  }
  const actions = moved.map(({ verdict, files }): UpdateAction => ({
    kind: "moved",
    verdict,
    files,
  }));
  if (changed.length === 0) return actions;
  const reviews = await reviewSkills(
    changed.map(({ installed, ...updated }) => ({
      name: updated.verdict.skill.name,
      files: updated.files,
      diff: updated.diff,
      change: {
        range: changeLabel(updated.verdict),
        stat: updated.diff.stat,
        patch: updated.diff.files,
      },
      updated,
      installed,
    })),
    options,
    reviewDecisions("Update"),
  );
  const flag = report.scope === "global" ? "-g" : "-p";
  for (const review of reviews) {
    const { item, findings } = review;
    const { name, files, updated } = item;
    const unchanged = review.unchanged.length;
    if (review.outcome === "approved") {
      const { acceptedRules } = review;
      actions.push({ kind: "update", updated, findings, unchanged, acceptedRules });
    } else if (review.outcome === "declined") {
      report.skills.push({ kind: "declined", name, findings, unchanged });
    } else {
      report.skills.push({
        kind: "blocked",
        name,
        findings,
        unchanged,
        retry: nikCommand("update", [name], [flag]),
        change: reportedChange(updated, integrityOf(files)),
      });
    }
  }
  return actions;
};

const applyUpdate = async (
  { updated: { verdict, files }, acceptedRules }: Extract<UpdateAction, { kind: "update" }>,
  destinationOf: DestinationOf,
): Promise<Applied> => {
  const { skill } = verdict;
  return applySkill(
    {
      name: skill.name,
      source: skill.source,
      path: skill.path,
      root: skill.root,
      revision: verdict.upstream,
      files: () => Promise.resolve(files),
      acceptedRules,
    },
    await destinationOf(skill),
  );
};

const CHECK_CONFLICTS = [
  ["all", "--all"],
  ["source", "--source"],
  ["yes", "--yes"],
  ["dangerousSkipCriticalApproval", "--dangerous-skip-critical-approval"],
  ["report", "--report"],
  ["minReleaseAge", "--min-release-age"],
  ["verbose", "--verbose"],
] as const;

const refuseCheckConflicts = (names: string[], options: UpdateOptions): void => {
  if (names.length > 0) throw usageError("Do not combine --check with skill names.");
  const conflict = CHECK_CONFLICTS.find(([key]) => options[key] !== undefined);
  if (conflict) throw usageError(`Do not combine --check with ${conflict[1]}.`);
};

interface CheckTarget {
  scope: Scope;
  loaded: LoadedLockfile;
  skills: InstalledSkill[];
  disabled: string[];
  blocked: PolicyViolation[];
  cooldown: Cooldown;
}

const byName = (a: { name: string }, b: { name: string }): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

const checkTarget = async (
  options: UpdateOptions,
  scopeNote: (message: string) => void,
): Promise<CheckTarget> => {
  const scope = resolveScope(options, scopeNote) ?? "project";
  const { minimumReleaseAge, policy } = await readProjectConfig(scope);
  const loaded = await loadLock(scope);
  const { enabled, disabled } = splitDisabled(loaded.lock);
  const installed = installedSkills(enabled);
  const blocked = policyViolations(policy, installed);
  const names = new Set(blocked.map(({ name }) => name));
  return {
    scope,
    loaded,
    skills: installed.filter(({ name }) => !names.has(name)).toSorted(byName),
    disabled: Object.keys(disabled.skills).toSorted(),
    blocked,
    cooldown: { days: minReleaseAge(undefined, minimumReleaseAge), now: unixNow() },
  };
};

// ssh fails instead of asking for a host key or a passphrase, so a check never waits on a prompt.
const checkVerdicts = (skills: InstalledSkill[], cooldown: Cooldown): Promise<UpdateVerdict[]> =>
  computeVerdicts(skills, [], cooldown, { sshBatch: true });

const runCheck = async (names: string[], options: UpdateOptions): Promise<void> => {
  refuseCheckConflicts(names, options);
  if (options.json) return runCheckJson(options);

  const { scope, skills, ...target } = await checkTarget(options, noteInFrame);
  const empty = Object.keys(target.loaded.lock.skills).length === 0;
  const emptyMessage = empty ? await emptyScopeMessage(scope) : "";
  intro("nik update --check");
  if (empty) {
    outro(emptyMessage);
    return;
  }
  reportDisabled(target.disabled, scope);
  for (const violation of target.blocked) logSourceBlocked(violation, scope);
  const { verdicts, gone }: Checked =
    skills.length === 0
      ? { verdicts: [], gone: new Map() }
      : await checkUpstream(skills, target.loaded, () => checkVerdicts(skills, target.cooldown));
  process.exitCode = checkExitCode(verdicts, target.blocked.length);
  reportCheck({ verdicts, gone }, scope);
  outro(checkSummary(verdicts, target.blocked.length, scope));
};

const reportCheck = ({ verdicts, gone }: Checked, scope: Scope): void => {
  const { moved, outdated } = reportVerdicts(verdicts, gone, scope);
  reportOutdated([...outdated, ...moved]);
  if (moved.length + outdated.length > 0) {
    log.info(safe`Run ${dim(`nik update${scopeFlag(scope)}`)} to choose which updates to install.`);
  }
};

const runCheckJson = async (options: UpdateOptions): Promise<void> => {
  const { scope, skills, ...target } = await checkTarget(options, logInfo);
  for (const violation of target.blocked) logSourceBlocked(violation, scope);
  const verdicts = await checkVerdicts(skills, target.cooldown);
  process.exitCode = checkExitCode(verdicts, target.blocked.length);
  console.log(
    JSON.stringify(
      {
        scope,
        lockfile: target.loaded.file,
        skills: verdicts.map(checkedSkill),
        disabled: target.disabled,
        blocked: target.blocked.map(({ name }) => name),
      },
      null,
      2,
    ),
  );
};
