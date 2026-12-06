import * as p from "@clack/prompts";
import { mentionKey, missingDeps, referrersTo, type MissingDep } from "../core/skill/deps.ts";
import { pathInRoot, type DiscoveredSkill } from "../core/source/discover.ts";
import type { SkillFile } from "../core/skill/files.ts";
import { emptyLock, readLock, splitDisabled, type Lockfile } from "../core/install/lockfile.ts";
import type { AgentId } from "../core/install/agents.ts";
import {
  lackingAgents,
  updateDestination,
  type InstalledSkill,
} from "../core/install/destination.ts";
import { storedFiles } from "../core/install/store.ts";
import type { Scope } from "../core/paths.ts";
import { otherScope } from "../core/install/scope.ts";
import { discoveryCoordinate, type Changes, type DiscoveryLocation } from "../core/source/index.ts";
import type { Revision } from "../core/source/revision.ts";
import type { OutdatedVerdict } from "../core/source/upstream.ts";
import { withSpinner } from "./prompt.ts";
import { logWarn } from "./report.ts";
import { dim, escapeLine, skillName } from "./style.ts";

export const warnMentions = (missing: MissingDep[], note: string): void => {
  for (const dep of missing) {
    logWarn(
      `${skillName(dep.from)} mentions ${skillName(dep.name)} at ${escapeLine(dep.file)}:${dep.line}. ${note}.`,
    );
  }
};

export const warnReferrers = async (
  survivors: InstalledSkill[],
  targets: string[],
): Promise<void> => {
  const batch = await Promise.all(
    survivors
      .filter((skill) => !targets.includes(skill.name))
      .map(async ({ name, source, path, integrity }) => ({
        name,
        source,
        path,
        files: await storedFiles(source, name, integrity).catch((e: Error) => {
          logWarn(`${skillName(name)}: mention check skipped. ${e.message}`);
          return [];
        }),
      })),
  );
  const known = targets.map((name) => survivors.find((skill) => skill.name === name) ?? { name });
  for (const [target, referrers] of referrersTo(batch, known)) {
    logWarn(`${skillName(target)} is referenced by ${referrers.map(skillName).join(", ")}`);
  }
};

const shellWord = (word: string): string =>
  /^[\w./:@%+=-]+$/u.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

export interface AddDestination {
  scope: Scope;
  agents?: AgentId[];
  copy?: boolean;
  copyPath?: string | undefined;
}

const addFlags = ({ scope, agents = [], copy = false, copyPath }: AddDestination): string =>
  [
    copy ? "--copy" : "",
    copyPath === undefined ? "" : `--path ${shellWord(copyPath)}`,
    agents.length > 0 ? `--agent ${agents.join(",")}` : "",
    scope === "global" ? "-g" : "-p",
  ]
    .filter(Boolean)
    .join(" ");

export const reportNotInstalled = (
  missing: MissingDep[],
  discovered: DiscoveryLocation,
  destination: AddDestination,
  ref?: string,
): void => {
  warnMentions(missing, "Not installed");
  const coordinate = discoveryCoordinate(discovered);
  if (coordinate === undefined) {
    logWarn("Cannot suggest an add command for this source.");
    return;
  }
  const pathOf = (dep: MissingDep): string =>
    dep.path === undefined ? dep.name : pathInRoot(discovered.root, dep.path);
  if (missing.some((dep) => escapeLine(pathOf(dep)) !== pathOf(dep))) {
    logWarn("Cannot generate an add command: a dependency name or path holds control characters.");
    return;
  }
  const selectorOf = (dep: MissingDep): string => shellWord(pathOf(dep));
  const at = ref === undefined ? "" : `@${ref}`;
  // `add` takes the path of a shadowed plugin copy only as its one skill.
  const commands = [
    missing.filter((dep) => dep.shadowed !== true).map(selectorOf),
    ...missing.filter((dep) => dep.shadowed === true).map((dep) => [selectorOf(dep)]),
  ].filter((selectors) => selectors.length > 0);
  const flags = addFlags(destination);
  for (const selectors of commands) {
    const lead = selectors.length === 1 ? "Add it" : "Add them";
    p.log.info(`${lead}: ${dim(`nik add ${coordinate}${at} ${selectors.join(" ")} ${flags}`)}`);
  }
};

export interface OtherScopeLock {
  scope: Scope;
  enabled: Lockfile;
}

export const readOtherScopeLock = async (scope: Scope): Promise<OtherScopeLock> => {
  const other = otherScope(scope);
  try {
    return { scope: other, enabled: splitDisabled(await readLock(other)).enabled };
  } catch (e) {
    logWarn(`${(e as Error).message}\nDependency check ignores ${other} scope.`);
    return { scope: other, enabled: emptyLock() };
  }
};

export const reportRecordedElsewhere = async (
  missing: MissingDep[],
  other: OtherScopeLock,
  agents: AgentId[],
): Promise<MissingDep[]> => {
  const remaining: MissingDep[] = [];
  for (const dep of missing) {
    const entry = other.enabled.skills[dep.name];
    if (
      agents.length === 0 ||
      entry === undefined ||
      (await lackingAgents({ ...entry, name: dep.name }, other.scope, agents)).length > 0
    ) {
      remaining.push(dep);
      continue;
    }
    p.log.info(
      `${skillName(dep.from)} mentions ${skillName(dep.name)}, recorded in ${other.scope} scope.`,
    );
  }
  return remaining;
};

export interface UpdatedFiles {
  verdict: OutdatedVerdict;
  files: SkillFile[];
  diff: Changes;
}

const discoveryKey = ({ source, skill, upstream }: OutdatedVerdict): string =>
  JSON.stringify([
    skill.source,
    source.kind === "local" ? null : upstream.commit,
    skill.branch,
    skill.root,
  ]);

// The hint is pasted unquoted, and parseCoordinate must read the ref back after @.
const PASTABLE_REF = /^[\w.+-]+$/u;

const pinnedRef = ({ pinnedAs, commit }: Revision): string | undefined =>
  pinnedAs !== undefined && PASTABLE_REF.test(pinnedAs) ? pinnedAs : commit;

export const reportUpdateDeps = async (
  updated: UpdatedFiles[],
  lock: Lockfile,
  other: OtherScopeLock,
  scope: Scope,
): Promise<void> => {
  const groups = Map.groupBy(updated, (item) => discoveryKey(item.verdict));
  for (const group of groups.values()) {
    const { source, upstream, skill } = group[0]!.verdict;
    let known: DiscoveredSkill[];
    try {
      known = await withSpinner(
        `Checking ${source.display} for dependencies`,
        () => source.discover(upstream.commit, skill.root),
        () => null,
      );
    } catch (e) {
      logWarn(`${source.display}: dependency check skipped. ${(e as Error).message}`);
      continue;
    }
    const inBatch = new Set(group.map((item) => item.verdict.skill.name));
    const missing = new Map<string, MissingDep>();
    const mentionedByAuto = new Set<string>();
    for (const item of group) {
      const { destination } = await updateDestination(item.verdict.skill, scope, lock);
      const mentioned = missingDeps(
        [{ ...item.verdict.skill, files: item.files }],
        known,
        (name) => lock.skills[name] !== undefined || inBatch.has(name),
      );
      const remaining = await reportRecordedElsewhere(
        mentioned,
        other,
        destination.kind === "path-copy" ? [] : destination.agents,
      );
      for (const dep of remaining) {
        missing.set(mentionKey(dep), dep);
        if (item.verdict.skill.track !== "pin") mentionedByAuto.add(mentionKey(dep));
      }
    }
    reportGroupHints(group, [...missing.values()], mentionedByAuto, scope);
  }
};

const reportGroupHints = (
  group: UpdatedFiles[],
  missing: MissingDep[],
  mentionedByAuto: Set<string>,
  scope: Scope,
): void => {
  const atLatest = missing.filter((dep) => mentionedByAuto.has(mentionKey(dep)));
  const atReviewed = missing.filter((dep) => !mentionedByAuto.has(mentionKey(dep)));
  if (atLatest.length > 0) {
    const followed = group.find((item) => item.verdict.skill.track !== "pin")!.verdict.skill;
    reportNotInstalled(atLatest, followed, { scope });
  }
  if (atReviewed.length > 0) {
    const { skill, upstream } = group.find((item) => item.verdict.skill.track === "pin")!.verdict;
    // The tree URL names the reviewed ref too, so it still resolves after the recorded ref is gone.
    const ref = pinnedRef(upstream);
    const reviewed = ref === undefined ? skill : { ...skill, pinnedAs: ref };
    reportNotInstalled(atReviewed, reviewed, { scope }, ref);
  }
};
