import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { cacheDir } from "../paths.ts";

const reposDir = (): string => join(cacheDir(), "repos");

// A readable name can stand for two sources, as `acme_tools_skills` does for `acme/tools-skills`
// and `acme-tools/skills`. The second source would then fetch from the first one's remote.
const keyOf = (repo: string): string => createHash("sha256").update(repo).digest("hex");

// `<key>` holds the first clone of a source, `<key>.1` its replacement, and so on. A replacement
// takes a new name because another run can still read the clone it replaces.
const cloneName = (key: string, generation: number): string =>
  generation === 0 ? key : `${key}.${generation}`;

const listRepos = (): Promise<string[]> =>
  readdir(reposDir()).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return [];
  });

const NO_CLONE = -1;

const newestGeneration = (key: string, names: string[]): number => {
  let newest = NO_CLONE;
  for (const name of names) {
    const generation = name === key ? 0 : Number(name.slice(key.length + 1));
    if (!Number.isSafeInteger(generation) || cloneName(key, generation) !== name) continue;
    newest = Math.max(newest, generation);
  }
  return newest;
};

export interface CacheSlot {
  // The clone to fetch into, absent on the first use of a source.
  current?: string;
  // Where a new clone goes.
  next: string;
}

export const cacheSlot = async (repo: string): Promise<CacheSlot> => {
  const key = keyOf(repo);
  const newest = newestGeneration(key, await listRepos());
  const next = join(reposDir(), cloneName(key, newest + 1));
  if (newest === NO_CLONE) return { next };
  return { current: join(reposDir(), cloneName(key, newest)), next };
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
