import { referrersTo } from "../core/skill/deps.ts";
import {
  mergeDependencies,
  openRevision,
  type Dependency,
  type Listing,
} from "../core/source/listing.ts";
import type { SkillFile } from "../core/skill/files.ts";
import {
  emptyLock,
  LockfileError,
  readLock,
  splitDisabled,
  type Lockfile,
} from "../core/install/lockfile.ts";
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
import { shownPlace } from "../core/scan/redact.ts";
import type { Revision } from "../core/source/revision.ts";
import type { OutdatedVerdict } from "../core/source/upstream.ts";
import { lockfileProblem } from "./errors.ts";
import { withSpinner } from "./prompt.ts";
import { logInfo, logWarn } from "./report.ts";
import { block, dim, holdsControl, joinText, safe, skillName, type SafeText } from "./style.ts";
import { nikCommand, shellWord } from "../core/shell-word.ts";
import { log } from "./log.ts";

export const noteMentions = (missing: Dependency[], note: string): void => {
  for (const dep of missing) {
    logInfo(
      safe`${skillName(dep.from)} mentions ${skillName(dep.name)} at ${shownPlace(dep)}. ${note}.`,
    );
  }
};

export const noteReferrers = async (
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
          logInfo(safe`${skillName(name)}: mention check skipped. ${block(e.message)}`);
          return [];
        }),
      })),
  );
  const known = targets.map((name) => survivors.find((skill) => skill.name === name) ?? { name });
  for (const [target, referrers] of referrersTo(batch, known)) {
    logInfo(safe`${skillName(target)} is referenced by ${joinText(referrers.map(skillName))}`);
  }
};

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
  missing: Dependency[],
  listing: Listing,
  discovered: DiscoveryLocation,
  destination: AddDestination,
  ref?: string,
): void => {
  noteMentions(missing, "Not installed");
  const coordinate = discoveryCoordinate(discovered);
  if (coordinate === undefined) {
    logInfo("Cannot suggest an add command for this source.");
    return;
  }
  const selectors = missing.flatMap(({ skills }) => skills.map((skill) => skill.selector));
  if (selectors.some(holdsControl)) {
    logInfo("Cannot generate an add command: a dependency name or path holds control characters.");
    return;
  }
  const target = shellWord(ref === undefined ? coordinate : `${coordinate}@${ref}`);
  const flags = addFlags(destination);
  const addCommand = (typed: string[]): SafeText =>
    dim(nikCommand(`add ${target}`, typed, [flags]));

  const settled = missing.filter(({ skills }) => skills.length === 1);
  for (const typed of listing.commands(settled.flatMap(({ skills }) => skills))) {
    log.info(safe`${typed.length === 1 ? "Add it" : "Add them"}: ${addCommand(typed)}`);
  }
  for (const { name, skills } of missing.filter((dep) => !settled.includes(dep))) {
    const commands = listing.commands(skills).map((typed) => safe`  ${addCommand(typed)}`);
    log.info(
      safe`${skills.length} skills are named ${skillName(name)}. Add the one you need:\n${joinText(commands, "\n")}`,
    );
  }
};

// parseCoordinate must read the ref back after @.
const PASTABLE_REF = /^[\w.+-]+$/u;

const pinnedRef = (name: string | undefined, { commit }: Revision): string | undefined =>
  name !== undefined && PASTABLE_REF.test(name) ? name : commit;

// `ref` is what the coordinate of this run names. A tree URL holds it already.
export const reportNotAdded = (
  missing: Dependency[],
  listing: Listing,
  ref: string | undefined,
  destination: AddDestination,
): void => {
  const { source, root, rev } = listing;
  const location = { source: source.id, root, ...rev };
  if (ref === undefined) {
    reportNotInstalled(missing, listing, location, destination);
    return;
  }
  const after = root ? undefined : pinnedRef(ref, rev);
  reportNotInstalled(missing, listing, { ...location, pinnedAs: ref }, destination, after);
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
    const problem = e instanceof LockfileError ? lockfileProblem(e) : block((e as Error).message);
    logWarn(safe`${problem}\nDependency check ignores ${other} scope.`);
    return { scope: other, enabled: emptyLock() };
  }
};

export const reportRecordedElsewhere = async (
  missing: Dependency[],
  other: OtherScopeLock,
  agents: AgentId[],
): Promise<Dependency[]> => {
  const remaining: Dependency[] = [];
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
    log.info(
      safe`${skillName(dep.from)} mentions ${skillName(dep.name)}, recorded in ${other.scope} scope.`,
    );
  }
  return remaining;
};

export interface UpdatedFiles {
  verdict: OutdatedVerdict;
  files: SkillFile[];
  diff: Pick<Changes, "stat" | "patch">;
}

const discoveryKey = ({ source, skill, upstream }: OutdatedVerdict): string =>
  JSON.stringify([
    skill.source,
    source.kind === "local" ? null : upstream.commit,
    skill.branch,
    skill.root,
  ]);

export const reportUpdateDeps = async (
  updated: UpdatedFiles[],
  lock: Lockfile,
  other: OtherScopeLock,
  scope: Scope,
): Promise<void> => {
  const groups = Map.groupBy(updated, (item) => discoveryKey(item.verdict));
  for (const group of groups.values()) {
    const { source, upstream, skill } = group[0]!.verdict;
    let listing: Listing;
    try {
      listing = await withSpinner(
        safe`Checking ${source.display} for dependencies`,
        () => openRevision(source, upstream, skill.root),
        () => null,
      );
    } catch (e) {
      logInfo(safe`${source.display}: dependency check skipped. ${block((e as Error).message)}`);
      continue;
    }
    const inBatch = new Set(group.map((item) => item.verdict.skill.name));
    const missing: Dependency[] = [];
    const mentionedByAuto = new Set<string>();
    for (const item of group) {
      const { destination } = await updateDestination(item.verdict.skill, scope, lock);
      const mentioned = listing.missing(
        [{ ...item.verdict.skill, files: item.files }],
        (name) => lock.skills[name] !== undefined || inBatch.has(name),
      );
      const remaining = await reportRecordedElsewhere(
        mentioned,
        other,
        destination.kind === "path-copy" ? [] : destination.agents,
      );
      missing.push(...remaining);
      if (item.verdict.skill.track !== "pin") {
        for (const { key } of remaining) mentionedByAuto.add(key);
      }
    }
    reportGroupHints(group, listing, mergeDependencies(missing), mentionedByAuto, scope);
  }
};

const reportGroupHints = (
  group: UpdatedFiles[],
  listing: Listing,
  missing: Dependency[],
  mentionedByAuto: Set<string>,
  scope: Scope,
): void => {
  const atLatest = missing.filter((dep) => mentionedByAuto.has(dep.key));
  const atReviewed = missing.filter((dep) => !mentionedByAuto.has(dep.key));
  if (atLatest.length > 0) {
    const followed = group.find((item) => item.verdict.skill.track !== "pin")!.verdict.skill;
    reportNotInstalled(atLatest, listing, followed, { scope });
  }
  if (atReviewed.length > 0) {
    const { skill, upstream } = group.find((item) => item.verdict.skill.track === "pin")!.verdict;
    // The tree URL names the reviewed ref too, so it still resolves after the recorded ref is gone.
    const ref = pinnedRef(upstream.pinnedAs, upstream);
    const reviewed = ref === undefined ? skill : { ...skill, pinnedAs: ref };
    reportNotInstalled(atReviewed, listing, reviewed, { scope }, ref);
  }
};
