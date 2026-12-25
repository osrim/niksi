import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Scope } from "../paths.ts";
import { isSkillContent } from "../skill/files.ts";
import { integrityOfDir } from "../skill/integrity.ts";
import { installedPaths, installedSkills } from "./destination.ts";
import {
  forgetSkill,
  lstatOf,
  placementDirs,
  readRecord,
  type RecordedSkill,
} from "./install-record.ts";
import { ownLinkAgents, skillPath, unlinkSkill } from "./link.ts";
import { splitDisabled, type Lockfile } from "./lockfile.ts";

// A skill niksi wrote in this checkout that the lockfile dropped or disabled since.
export type Leftover = { name: string; disabled: boolean } & (
  | { kind: "removed" }
  // Edited since niksi wrote it, or in a directory that niksi has no proof it created.
  | { kind: "edited" | "not-created"; paths: string[] }
  | { kind: "failed"; error: unknown }
);

type DirState = "absent" | "unedited" | "edited" | "not-created";

// Integrity does not cover these, so a match alone would delete them unseen.
const holdsUncoveredContent = async (dir: string): Promise<boolean> => {
  const entries = await readdir(dir, { withFileTypes: true });
  if (entries.length === 0) return true;
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!isSkillContent(entry.name)) return true;
      if (await holdsUncoveredContent(join(dir, entry.name))) return true;
    } else if (!entry.isFile() && !entry.isSymbolicLink()) return true;
  }
  return false;
};

const dirState = async (dir: string, { integrity, created }: RecordedSkill): Promise<DirState> => {
  const stats = await lstatOf(dir);
  if (stats === undefined) return "absent";
  if (!stats.isDirectory() || !created.includes(String(stats.ino))) return "not-created";
  if ((await integrityOfDir(dir)) !== integrity) return "edited";
  return (await holdsUncoveredContent(dir)) ? "edited" : "unedited";
};

const enabledInodes = async (lock: Lockfile, scope: Scope): Promise<Set<string>> => {
  const inodes = new Set<string>();
  for (const skill of installedSkills(splitDisabled(lock).enabled)) {
    for (const path of await installedPaths(skill, scope)) {
      const stats = await lstatOf(path);
      if (stats) inodes.add(String(stats.ino));
    }
  }
  return inodes;
};

const settle = async (
  name: string,
  scope: Scope,
  skill: RecordedSkill,
  inUse: Set<string>,
): Promise<{ kind: "removed" } | { kind: "edited" | "not-created"; paths: string[] } | null> => {
  const links = skill.placement.kind === "link" ? await ownLinkAgents(name, scope) : [];
  const dirs: { path: string; state: DirState }[] = [];
  // A path copy that now resolves outside the project is out of reach.
  const paths = await placementDirs(name, scope, skill.placement).catch(() => []);
  for (const path of paths) {
    const state = await dirState(path, skill);
    const shared = inUse.has(String((await lstatOf(path))?.ino));
    if (state !== "absent" && !shared) dirs.push({ path, state });
  }
  if (dirs.length === 0 && links.length === 0) {
    await forgetSkill(scope, name);
    return null;
  }
  const kept = (["edited", "not-created"] as const).find((kind) =>
    dirs.some(({ state }) => state === kind),
  );
  if (kept !== undefined) {
    // Without its record, a directory is unmanaged and `adopt` offers it. A link never is.
    if (kept === "not-created" && skill.placement.kind !== "link") await forgetSkill(scope, name);
    const linkPaths = links.map((agent) => skillPath(name, scope, agent));
    return { kind: kept, paths: [...dirs.map(({ path }) => path), ...linkPaths] };
  }
  for (const agent of links) await unlinkSkill(name, scope, agent);
  for (const { path } of dirs) await rm(path, { recursive: true, force: true });
  await forgetSkill(scope, name);
  return { kind: "removed" };
};

// Deletes only what niksi created and nobody changed. The record is untrusted: it names skills,
// and each path is worked out again and proven to be niksi's before it goes.
export const removeLeftovers = async (scope: Scope, lock: Lockfile): Promise<Leftover[]> => {
  const leftovers: Leftover[] = [];
  const dropped = Object.entries(await readRecord(scope)).filter(
    ([name]) => lock.skills[name] === undefined || lock.skills[name].disabled === true,
  );
  if (dropped.length === 0) return leftovers;
  const inUse = await enabledInodes(lock, scope);
  for (const [name, skill] of dropped) {
    const disabled = lock.skills[name] !== undefined;
    try {
      const settled = await settle(name, scope, skill, inUse);
      if (settled) leftovers.push({ name, disabled, ...settled });
    } catch (error) {
      leftovers.push({ name, disabled, kind: "failed", error });
    }
  }
  return leftovers;
};
