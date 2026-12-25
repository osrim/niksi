import { lstat } from "node:fs/promises";
import type { Scope } from "../paths.ts";
import { integrityOfDir } from "../skill/integrity.ts";
import { AGENT_IDS } from "./agents.ts";
import { canGo } from "./can-go.ts";
import { installedSkills, localSourceDir, recordedPaths } from "./destination.ts";
import {
  directoriesOf,
  directoryState,
  forgetSkill,
  readRecord,
  wroteLink,
  type RecordedSkill,
} from "./install-record.ts";
import { canonicalPath, displayPath, linksInto, skillPath } from "./link.ts";
import { emptyLock, readLock, splitDisabled, type Lockfile } from "./lockfile.ts";
import { pathCopyTarget } from "./path-copy.ts";
import { setAside, strandedItems } from "./replace.ts";
import { otherScope } from "./scope.ts";
import { isInside, present, realpathOrNearest } from "./target.ts";

// Why niksi left a skill on disk, with the paths to look at. For `source`, the skills that need it.
type Kept = {
  kind: "edited" | "not-created" | "copied" | "linked" | "source" | "only-copy" | "interrupted";
  paths: string[];
};

// A skill niksi wrote in this checkout that the lockfile dropped or disabled since.
export type Leftover = { name: string; disabled: boolean } & (
  | { kind: "removed" }
  | Kept
  | { kind: "failed"; error: unknown }
);

const onDisk = async (path: string): Promise<string | undefined> => {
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
      const id = await onDisk(path);
      if (id !== undefined) taken.add(id);
    }
  }
  return async (path) => taken.has((await onDisk(path)) ?? "");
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

const skillsReadFrom = async (dir: string, scope: Scope, lock: Lockfile): Promise<string[]> => {
  const root = await realpathOrNearest(dir);
  const other = await readLock(otherScope(scope)).catch(emptyLock);
  const names: string[] = [];
  for (const skill of [lock, other].flatMap(installedSkills)) {
    const source = await localSourceDir(skill);
    if (source !== undefined && isInside(source, root)) names.push(skill.name);
  }
  return names;
};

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

// Only a linked skill is ever removed: its canonical copy, and the links that niksi made to it.
// Everything else that is still there keeps the whole skill.
const settle = async (
  scope: Scope,
  lock: Lockfile,
  record: RecordedSkill,
  isEnabled: (path: string) => Promise<boolean>,
): Promise<{ kind: "removed" } | Kept | undefined> => {
  const { name } = record;
  const canonical = canonicalPath(name, scope);
  const places = [canonical, ...AGENT_IDS.map((agent) => skillPath(name, scope, agent))];
  const stranded = (await Promise.all(places.map(strandedItems))).flat();
  if (stranded.length > 0) return { kind: "interrupted", paths: stranded };

  const links = await linksInto(canonical);
  const linked = present(canonical) ? [canonical, ...links] : links;
  const copies: string[] = [];
  for (const copy of await copiesOf(scope, record)) if (!(await isEnabled(copy))) copies.push(copy);
  if (linked.length + copies.length === 0 || (await isEnabled(canonical))) {
    await forgetSkill(scope, name);
    return undefined;
  }
  // A path copy can sit in the canonical directory, so the record or a disabled entry can only add
  // a reason to keep it.
  if (copies.length > 0 || isCopy(record) || isCopy(lock.skills[name])) {
    return { kind: "copied", paths: [...new Set([...copies, ...linked])] };
  }

  if (present(canonical)) {
    const state = await directoryState(scope, record, canonical);
    if (state !== "unchanged") return { kind: state, paths: linked };
  }
  const foreign: string[] = [];
  for (const link of links) if (!(await wroteLink(scope, record, link))) foreign.push(link);
  if (foreign.length > 0) return { kind: "linked", paths: foreign };
  const readers = await skillsReadFrom(canonical, scope, lock);
  if (readers.length > 0) return { kind: "source", paths: readers };
  if (present(canonical)) {
    const { source = "", path = "" } = lock.skills[name] ?? record;
    const skill = { name, source, path, integrity: await integrityOfDir(canonical) };
    const { kind } = await canGo(skill, { scope, folders: [canonical] });
    if (kind !== "goes") return { kind: "only-copy", paths: linked };
  }
  return remove(scope, record, links);
};

export const removeLeftovers = async (scope: Scope, lock: Lockfile): Promise<Leftover[]> => {
  const leftovers: Leftover[] = [];
  const dropped = Object.values(await readRecord(scope)).filter(
    ({ name }) => lock.skills[name] === undefined || lock.skills[name].disabled === true,
  );
  if (dropped.length === 0) return leftovers;
  const isEnabled = await enabledDirectories(lock, scope);
  for (const record of dropped) {
    const { name } = record;
    const disabled = lock.skills[name] !== undefined;
    try {
      const settled = await settle(scope, lock, record, isEnabled);
      if (settled) leftovers.push({ name, disabled, ...settled });
    } catch (error) {
      leftovers.push({ name, disabled, kind: "failed", error });
    }
  }
  return leftovers;
};
