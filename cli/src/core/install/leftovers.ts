import { lstat } from "node:fs/promises";
import type { Scope } from "../paths.ts";
import { AGENT_IDS } from "./agents.ts";
import { installedSkills, recordedPaths, type InstalledSkill } from "./destination.ts";
import {
  directoriesOf,
  directoryState,
  forgetSkill,
  readRecord,
  wroteLink,
  type RecordedSkill,
} from "./install-record.ts";
import { canonicalPath, displayPath, linksInto, skillPath } from "./link.ts";
import { splitDisabled, type Lockfile } from "./lockfile.ts";
import { pathCopyTarget } from "./path-copy.ts";
import { planRemoval, type Outcome } from "./removal-plan.ts";
import { setAside, strandedItems } from "./replace.ts";
import { present } from "./target.ts";

// Why niksi left a skill on disk, with the paths to look at. For `needed`, the skills that need it.
type Kept = {
  kind: "edited" | "not-created" | "copied" | "linked" | "only-copy" | "needed" | "interrupted";
  paths: string[];
};

// A skill niksi wrote in this checkout that the lockfile dropped or disabled since.
export type Leftover = { name: string; disabled: boolean } & (
  | { kind: "removed" }
  | Kept
  | { kind: "failed"; error: unknown }
);

const identityOnDisk = async (path: string): Promise<string | undefined> => {
  const stats = await lstat(path, { bigint: true }).catch(() => undefined);
  return stats && `${stats.dev}:${stats.ino}`;
};

// A skill renamed only in case shares its directories with the new name on a disk that ignores case.
const enabledDirectories = async (
  lock: Lockfile,
  scope: Scope,
): Promise<(path: string) => Promise<boolean>> => {
  const taken = new Set<string>();
  for (const skill of installedSkills(splitDisabled(lock).enabled)) {
    for (const path of await recordedPaths(skill, scope).catch(() => [])) {
      const id = await identityOnDisk(path);
      if (id !== undefined) taken.add(id);
    }
  }
  return async (path) => taken.has((await identityOnDisk(path)) ?? "");
};

// Every copy of a skill added with `--copy`, and every directory niksi wrote for an earlier entry.
// No path comes from the record alone: the skill name gives it, or the identity must match.
const copiesOf = async (scope: Scope, record: RecordedSkill): Promise<string[]> => {
  const { name, copy, copyPath } = record;
  const paths = await directoriesOf(scope, record);
  if (copyPath !== undefined) {
    paths.push(
      ...(await pathCopyTarget(name, copyPath).then(
        (path) => [path],
        () => [],
      )),
    );
  } else if (copy) {
    paths.push(...AGENT_IDS.map((agent) => skillPath(name, scope, agent)));
  }
  const canonical = canonicalPath(name, scope);
  return [...new Set(paths)].filter((path) => path !== canonical && present(path)).toSorted();
};

const isCopy = (skill: Pick<RecordedSkill, "copy" | "copyPath"> | undefined): boolean =>
  skill?.copy === true || skill?.copyPath !== undefined;

// Moves the canonical copy away first and judges it there, so an edit saved after the first look is
// found before anything is deleted. Links go last, and only links that niksi made.
const remove = async (
  scope: Scope,
  record: RecordedSkill,
  links: string[],
): Promise<{ kind: "removed" } | Kept> => {
  const canonical = canonicalPath(record.name, scope);
  const aside = present(canonical) ? await setAside(canonical) : undefined;
  const changed = async (): Promise<Kept | undefined> => {
    const state = aside && (await directoryState(scope, record, canonical, aside.path));
    if (state && state !== "unchanged") return { kind: state, paths: [canonical, ...links] };
    for (const link of links) {
      const taken = await setAside(link);
      if (!(await wroteLink(scope, record, link, taken.path))) {
        await taken.restore(`${displayPath(link)} changed while niksi removed it.`);
        return { kind: "linked", paths: [link] };
      }
      await taken.discard();
    }
    return undefined;
  };
  let kept: Kept | undefined;
  try {
    kept = await changed();
  } catch (e) {
    await aside?.restore(e);
    throw e;
  }
  if (kept) {
    await aside?.restore(`${displayPath(canonical)} changed while niksi removed it.`);
    return kept;
  }
  const stuck = await aside?.discard();
  if (stuck) throw new Error(`could not remove ${displayPath(stuck)}\nDelete it yourself.`);
  await forgetSkill(scope, record.name);
  return { kind: "removed" };
};

interface Judged {
  record: RecordedSkill;
  // Why it stays. Undefined when only the plan for the whole run can still keep it.
  kept: Kept | undefined;
  places: string[];
  links: string[];
}

// Only a linked skill is ever removed: its canonical copy, and the links that niksi made to it.
// Everything else that is still there keeps the whole skill.
const judge = async (
  scope: Scope,
  lock: Lockfile,
  record: RecordedSkill,
  isEnabled: (path: string) => Promise<boolean>,
): Promise<Judged | undefined> => {
  const { name } = record;
  const canonical = canonicalPath(name, scope);
  const links = await linksInto(canonical);
  const linked = present(canonical) ? [canonical, ...links] : links;
  const copies: string[] = [];
  for (const copy of await copiesOf(scope, record)) if (!(await isEnabled(copy))) copies.push(copy);
  const places = [...new Set([...copies, ...linked])];
  const judged = (kept?: Kept): Judged => ({ record, kept, places, links });

  const own = [canonical, ...AGENT_IDS.map((agent) => skillPath(name, scope, agent))];
  const stranded = (await Promise.all(own.map(strandedItems))).flat();
  if (stranded.length > 0) return judged({ kind: "interrupted", paths: stranded });
  if (places.length === 0 || (await isEnabled(canonical))) {
    await forgetSkill(scope, name);
    return undefined;
  }
  // A path copy can sit in the canonical directory, so the record or a disabled entry can only add
  // a reason to keep it.
  if (copies.length > 0 || isCopy(record) || isCopy(lock.skills[name])) {
    return judged({ kind: "copied", paths: places });
  }
  if (present(canonical)) {
    const state = await directoryState(scope, record, canonical);
    if (state !== "unchanged") return judged({ kind: state, paths: linked });
  }
  const foreign: string[] = [];
  for (const link of links) if (!(await wroteLink(scope, record, link))) foreign.push(link);
  return judged(foreign.length > 0 ? { kind: "linked", paths: foreign } : undefined);
};

const NO_SOURCE: Pick<RecordedSkill, "source" | "path"> = {};

// The entry is gone or disabled, so this describes what is still on disk. A record can come from a
// commit, so its source counts only for a skill whose files niksi proved to have written.
const describe = (lock: Lockfile, { record, kept }: Judged): InstalledSkill => {
  const { name } = record;
  const { source = "", path = "" } = lock.skills[name] ?? (kept === undefined ? record : NO_SOURCE);
  return { name, source, path, integrity: "", track: "auto" };
};

const keptByPlan = (scope: Scope, { places }: Judged, outcome: Outcome): Kept | undefined => {
  if (outcome.kind === "delete") return undefined;
  if (outcome.neededBy.length === 0) return { kind: "only-copy", paths: places };
  const names = outcome.neededBy.map((holder) =>
    holder.scope === scope ? holder.name : `${holder.name} (${holder.scope})`,
  );
  return { kind: "needed", paths: names };
};

export const removeLeftovers = async (scope: Scope, lock: Lockfile): Promise<Leftover[]> => {
  const dropped = Object.values(await readRecord(scope)).filter(
    ({ name }) => lock.skills[name] === undefined || lock.skills[name].disabled === true,
  );
  if (dropped.length === 0) return [];
  const settled = new Map<
    string,
    { kind: "removed" } | Kept | { kind: "failed"; error: unknown }
  >();
  const judged: Judged[] = [];
  const isEnabled = await enabledDirectories(lock, scope);
  for (const record of dropped) {
    try {
      const one = await judge(scope, lock, record, isEnabled);
      if (one) judged.push(one);
      if (one?.kept) settled.set(record.name, one.kept);
    } catch (error) {
      settled.set(record.name, { kind: "failed", error });
    }
  }
  const removable = judged.filter(({ kept }) => kept === undefined);
  const onDisk = new Map(judged.map((one) => [one.record.name, one]));
  const plan = await planRemoval({
    skills: [
      ...installedSkills(lock).filter(({ name }) => !onDisk.has(name)),
      ...judged.map((one) => describe(lock, one)),
    ],
    scope,
    selected: removable.map(({ record }) => record.name),
    placesOf: new Map(judged.map(({ record, places }) => [record.name, places])),
  });
  for (const one of removable) {
    const { name } = one.record;
    try {
      const kept = keptByPlan(scope, one, plan.get(name)!);
      settled.set(name, kept ?? (await remove(scope, one.record, one.links)));
    } catch (error) {
      settled.set(name, { kind: "failed", error });
    }
  }
  return dropped.flatMap(({ name }) => {
    const outcome = settled.get(name);
    const disabled = lock.skills[name] !== undefined;
    return outcome === undefined ? [] : [{ name, disabled, ...outcome }];
  });
};
