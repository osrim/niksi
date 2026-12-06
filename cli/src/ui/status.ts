import { readLock } from "../core/install/lockfile.ts";
import type { Scope } from "../core/paths.ts";
import type { PolicyViolation } from "../core/policy.ts";
import { PROJECT_CONFIG_NAME } from "../core/project-config.ts";
import { describeAge, describeWaiting } from "../core/source/release-age.ts";
import { displayLabel, shortId } from "../core/source/revision.ts";
import { otherScope, scopeFlag } from "../core/install/scope.ts";
import {
  type GoneVerdict,
  type MovedVerdict,
  type OutdatedVerdict,
  type UpdatableVerdict,
  type UpdateVerdict,
} from "../core/source/upstream.ts";
import { fail, markFailed } from "./prompt.ts";
import { logError, logWarn } from "./report.ts";
import { bold, dim, skillName, tildify } from "./style.ts";
import { log } from "./log.ts";

export const emptyScopeMessage = async (scope: Scope): Promise<string> => {
  const other = otherScope(scope);
  const count = Object.keys((await readLock(other)).skills).length;
  const base = `Nothing installed (${scope}).`;
  if (count === 0) return base;
  const hint = other === "global" ? "pass -g to see them" : "run from the project to see them";
  return `${base} ${count} in ${other} scope. ${hint}.`;
};

export const sourceGone = (path: string): string => `source no longer has ${path || "this skill"}`;

export const removeHint = (name: string, scope: Scope): string => {
  // From the home directory, a command without -p acts on the global scope.
  const flag = scope === "global" ? "-g" : "-p";
  return `Run ${dim(`nik remove ${name} ${flag}`)} to remove it.`;
};

export const reportModified = (names: string[], remedy: string): void => {
  logWarn(
    [
      `${names.length} skill(s) modified since install: ${names.map(skillName).join(", ")}`,
      remedy,
    ].join("\n"),
  );
};

export const reportDisabled = (names: string[], scope: Scope): void => {
  if (names.length === 0) return;
  log.info(
    `${names.length} disabled: ${names.map(skillName).join(", ")}\nRun \`nik enable${scopeFlag(scope)}\`.`,
  );
};

export const refuseViolations = (violations: PolicyViolation[], outcome: string): void => {
  if (violations.length === 0) return;
  for (const { name, reason } of violations) logError(`${skillName(name)}: ${reason}`);
  fail(
    `${outcome}\nRemove these skills with \`nik remove\`, or allow their sources in ${PROJECT_CONFIG_NAME}.`,
  );
};

export const logSourceBlocked = ({ name, reason }: PolicyViolation): void => {
  logError(
    `${skillName(name)}: ${reason}\nRemove it with \`nik remove ${name}\`, or allow its source in ${PROJECT_CONFIG_NAME}.`,
  );
};

export const warnRestored = (name: string): void => {
  logWarn(`${skillName(name)}: restored local edits from the source`);
};

export const warnLeftover = (name: string, path: string): void => {
  logWarn(`${skillName(name)}: could not remove ${tildify(path)}\nDelete it yourself.`);
};

const goneMessage = ({ skill, source }: GoneVerdict, scope: Scope): string => {
  const remedy = source.kind === "local" ? `\n${removeHint(skill.name, scope)}` : "";
  return `${skillName(skill.name)}: ${sourceGone(skill.path)}.${remedy}`;
};

export const reportVerdicts = (
  verdicts: UpdateVerdict[],
  requested: string[],
  scope: Scope,
): { moved: MovedVerdict[]; outdated: OutdatedVerdict[]; upToDate: string[] } => {
  const moved: MovedVerdict[] = [];
  const outdated: OutdatedVerdict[] = [];
  const upToDate: string[] = [];
  for (const verdict of verdicts) {
    const { skill } = verdict;
    const failed = (message: string): void => {
      logError(message);
      if (requested.includes(skill.name)) markFailed();
    };
    switch (verdict.kind) {
      case "unreachable":
        failed(`${skillName(skill.name)}: no upstream. ${verdict.error}`);
        break;
      case "gone":
        failed(goneMessage(verdict, scope));
        break;
      case "rewritten":
        failed(
          `${skillName(skill.name)}: pinned ref "${verdict.pinnedAs}" was rewritten. ${shortId({ commit: verdict.expected })} → ${shortId({ commit: verdict.actual })}.\nReinstall to accept it.`,
        );
        break;
      case "pinned":
        log.info(
          `${skillName(skill.name)}: pinned at ${displayLabel(skill)}. Latest: ${displayLabel(verdict.upstream)}.\nRun ${dim(`nik update ${skill.name}${scopeFlag(scope)}`)} to update.`,
        );
        break;
      case "moved":
        moved.push(verdict);
        break;
      case "outdated":
        outdated.push(verdict);
        break;
      case "up-to-date":
        upToDate.push(skill.name);
        break;
    }
  }
  return { moved, outdated, upToDate };
};

const describeAhead = (verdict: OutdatedVerdict): string =>
  verdict.ahead > 0 ? `${verdict.ahead} new commit(s)` : "content changed";

const describeChange = (verdict: UpdatableVerdict): string => {
  if (verdict.kind === "moved") return "no file changes";
  const range = revisionRange(verdict);
  return range ? `${describeAhead(verdict)} (${range})` : describeAhead(verdict);
};

const describeWithAge = (change: string, verdict: UpdatableVerdict): string =>
  [
    change,
    ...(verdict.age === undefined ? [] : [describeAge(verdict.age)]),
    ...(verdict.kind === "outdated" && verdict.waiting ? ["waits for cooldown"] : []),
  ].join(", ");

export const describeUpdate = (verdict: UpdatableVerdict): string =>
  describeWithAge(describeChange(verdict), verdict);

// A picker row leaves the revision range to its group line.
export const describeCandidate = (verdict: UpdatableVerdict): string =>
  describeWithAge(verdict.kind === "moved" ? "no file changes" : describeAhead(verdict), verdict);

export const reportWaiting = (verdict: UpdatableVerdict, scope: Scope): void => {
  const { skill, upstream, age = 0 } = verdict;
  log.info(
    `${skillName(skill.name)}: ${describeWaiting(displayLabel(upstream), age)}\nRun ${dim(`nik update ${skill.name}${scopeFlag(scope)}`)} to update it now.`,
  );
};

export const revisionRange = (verdict: UpdatableVerdict): string => {
  const to = displayLabel(verdict.upstream);
  return to ? `${displayLabel(verdict.skill)} → ${to}` : "";
};

export const friendlySource = (source: string): string =>
  source
    .replace(/^(https?:\/\/|ssh:\/\/|git@|file:\/\/)/u, "")
    .replace(/^github\.com[:/]/u, "")
    .replace(/\.git$/u, "");

export const groupLabel = (source: string, items: UpdatableVerdict[]): string => {
  const name = bold(friendlySource(source));
  const oldTags = new Set(items.map((verdict) => displayLabel(verdict.skill)));
  const newTags = new Set(items.map((verdict) => displayLabel(verdict.upstream)));
  if (oldTags.size !== 1 || newTags.size !== 1) return name;
  const [oldTag] = oldTags;
  const [newTag] = newTags;
  return newTag === "" || oldTag === newTag ? name : `${name} (${oldTag} → ${newTag})`;
};
