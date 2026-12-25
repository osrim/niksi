import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { cacheDir } from "../paths.ts";
import { sharedLock, tryExclusiveLock, type FileLock } from "./file-lock.ts";

// `<key>` holds the first clone of a source, `<key>.1` its replacement, and so on. A replacement
// takes a new name because another run can still read the clone it replaces.
const CLONE = /^([0-9a-f]{64})(?:\.(\d+))?$/u;
// The random part is what `mkdtemp` adds. niksi 0.5 and older use `<key>.new` alone.
const WORK = /^[0-9a-f]{64}\.new(?:-[A-Za-z0-9]{6})?$/u;

// The lock cannot show every run: niksi 0.5 and older take none, and some network drives have no
// locks. `git gc` waits as long before it deletes an object that a running process may need.
const UNUSED_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

const reposDir = (): string => join(cacheDir(), "repos");
const lockFile = (): string => join(cacheDir(), "repos.lock");

// A readable name can stand for two sources, as `acme_tools_skills` does for `acme/tools-skills`
// and `acme-tools/skills`. The second source would then fetch from the first one's remote.
const keyOf = (repo: string): string => createHash("sha256").update(repo).digest("hex");

const cloneName = (key: string, generation: number): string =>
  generation === 0 ? key : `${key}.${generation}`;

const listRepos = (): Promise<string[]> =>
  readdir(reposDir()).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return [];
  });

// The generations of each source in the cache, oldest first.
const generationsIn = (names: string[]): Map<string, number[]> => {
  const generations = new Map<string, number[]>();
  for (const name of names) {
    const match = CLONE.exec(name);
    if (!match) continue;
    const key = match[1]!;
    const generation = Number(match[2] ?? 0);
    if (cloneName(key, generation) !== name) continue;
    generations.set(key, [...(generations.get(key) ?? []), generation]);
  }
  for (const list of generations.values()) list.sort((a, b) => a - b);
  return generations;
};

export interface CacheSlot {
  // The clone to fetch into, absent on the first use of a source.
  current?: string;
  // Where a new clone goes.
  next: string;
}

export const cacheSlot = async (repo: string): Promise<CacheSlot> => {
  const key = keyOf(repo);
  const generation = generationsIn(await listRepos())
    .get(key)
    ?.at(-1);
  if (generation === undefined) return { next: join(reposDir(), key) };
  return {
    current: join(reposDir(), cloneName(key, generation)),
    next: join(reposDir(), cloneName(key, generation + 1)),
  };
};

export const createWorkDir = async (repo: string): Promise<string> => {
  await mkdir(reposDir(), { recursive: true });
  return mkdtemp(join(reposDir(), `${keyOf(repo)}.new-`));
};

// false when another run placed its clone there first.
export const placeClone = async (work: string, next: string): Promise<boolean> => {
  try {
    await rename(work, next);
    return true;
  } catch (e) {
    const code = e instanceof Error && "code" in e ? e.code : undefined;
    if (code !== "ENOTEMPTY" && code !== "EEXIST") throw e;
    return false;
  }
};

const deleteUnused = async (name: string, unusedSince: string): Promise<void> => {
  try {
    const { mtimeMs } = await stat(join(reposDir(), unusedSince));
    if (Date.now() - mtimeMs <= UNUSED_AFTER_MS) return;
    await rm(join(reposDir(), name), { recursive: true, force: true });
  } catch {}
};

const lockCache = (): FileLock | null => {
  try {
    return tryExclusiveLock(lockFile());
  } catch {
    return null;
  }
};

// Deletes interrupted and replaced clones while no other run uses the cache. Best effort: a later
// run tries again.
export const sweepClones = async (): Promise<void> => {
  using lock = lockCache();
  if (!lock) return;
  const names = await listRepos();
  for (const name of names) if (WORK.test(name)) await deleteUnused(name, name);
  for (const [key, generations] of generationsIn(names)) {
    for (const [index, generation] of generations.slice(0, -1).entries()) {
      // Runs used a replaced clone until its replacement appeared.
      await deleteUnused(cloneName(key, generation), cloneName(key, generations[index + 1]!));
    }
  }
};

// Held until the process ends, because a run reads its clones until then.
const joined = new Map<string, Promise<FileLock | null>>();

const sweepAndLock = async (): Promise<FileLock | null> => {
  await mkdir(reposDir(), { recursive: true });
  await sweepClones();
  // Without locks, as on some network drives, the run goes on and only the age protects its clones.
  return sharedLock(lockFile()).catch(() => null);
};

// Call it before any other use of the cache. No sweep deletes a clone while this run lasts.
export const joinCache = async (): Promise<void> => {
  const path = lockFile();
  let lock = joined.get(path);
  if (!lock) {
    lock = sweepAndLock();
    joined.set(path, lock);
    lock.catch(() => joined.delete(path));
  }
  await lock;
};
