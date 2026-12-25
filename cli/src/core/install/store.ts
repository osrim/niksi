import { existsSync, type Dirent } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { readDirFiles, writeFiles, type SkillFile } from "../skill/files.ts";
import { integrityHex, integrityOfDir } from "../skill/integrity.ts";
import { isInside } from "./target.ts";
import { childPath, storeDir } from "../paths.ts";

export const sourceKey = (source: string): string =>
  source.replace(/^[a-z+]+:\/\//u, "").replace(/[^a-zA-Z0-9._-]/gu, "_");

const entryDir = (source: string): string => {
  const dir = join(storeDir(), sourceKey(source));
  if (dirname(dir) !== storeDir()) throw new Error(`invalid source ${JSON.stringify(source)}`);
  return dir;
};

export const storeEntryPath = (source: string, name: string, integrity: string): string =>
  `${childPath(entryDir(source), name)}@${integrityHex(integrity).slice(0, 12)}`;

export const storedFiles = (
  source: string,
  name: string,
  integrity: string,
): Promise<SkillFile[]> =>
  readDirFiles(storeEntryPath(source, name, integrity)).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return [];
  });

export class IntegrityError extends Error {
  constructor(
    readonly expected: string,
    readonly actual: string,
  ) {
    super("integrity mismatch");
  }
}

export const entryMatches = async (entry: string, expected: string): Promise<boolean> =>
  (await integrityOfDir(entry)) === expected;

export const storeHolds = async (
  source: string,
  name: string,
  integrity: string,
): Promise<boolean> => {
  const entry = storeEntryPath(source, name, integrity);
  return existsSync(entry) && (await entryMatches(entry, integrity));
};

export interface Materialized {
  integrity: string;
  entry: string;
  restored: boolean;
}

export const materialize = async (
  source: string,
  name: string,
  files: SkillFile[],
  expected?: string,
): Promise<Materialized> => {
  await mkdir(entryDir(source), { recursive: true });
  const tmp = await mkdtemp(`${childPath(entryDir(source), name)}.tmp-`);
  try {
    await writeFiles(tmp, files);
    const integrity = await integrityOfDir(tmp);
    if (expected !== undefined && integrity !== expected) {
      throw new IntegrityError(expected, integrity);
    }
    const entry = storeEntryPath(source, name, integrity);
    return await oneAtATime(entry, () => settleEntry(tmp, entry, integrity));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
};

const placing = new Map<string, Promise<unknown>>();

// Calls in this process that place one entry take turns, so a repair never removes another's result.
const oneAtATime = async <T>(key: string, run: () => Promise<T>): Promise<T> => {
  const current = (placing.get(key) ?? Promise.resolve()).then(run);
  const settled = current.catch(() => {});
  placing.set(key, settled);
  try {
    return await current;
  } finally {
    if (placing.get(key) === settled) placing.delete(key);
  }
};

const settleEntry = async (
  tmp: string,
  entry: string,
  integrity: string,
): Promise<Materialized> => {
  const present = existsSync(entry);
  const restored = present && !(await entryMatches(entry, integrity));
  if (present && !restored) return { integrity, entry, restored };
  if (restored) await rm(entry, { recursive: true, force: true });
  await placeEntry(tmp, entry, integrity);
  return { integrity, entry, restored };
};

// Another process can place the same entry between the check and the rename.
const placeEntry = async (tmp: string, entry: string, integrity: string): Promise<void> => {
  try {
    await rename(tmp, entry);
  } catch (e) {
    const code = e instanceof Error && "code" in e ? e.code : undefined;
    if ((code !== "ENOTEMPTY" && code !== "EEXIST") || !(await entryMatches(entry, integrity))) {
      throw e;
    }
  }
};

export interface PruneCandidate {
  path: string;
  bytes: number;
}

const sizeOf = async (path: string): Promise<number> => {
  const stats = await lstat(path);
  if (stats.isSymbolicLink()) return Buffer.byteLength(await readlink(path));
  if (!stats.isDirectory()) return stats.size;
  let total = 0;
  for (const child of await readdir(path)) total += await sizeOf(join(path, child));
  return total;
};

const candidate = async (path: string): Promise<PruneCandidate> => ({
  path,
  bytes: await sizeOf(path),
});

const listDir = (dir: string): Promise<Dirent[]> =>
  readdir(dir, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return [];
  });

export const prunePlan = async (kept: Set<string>): Promise<PruneCandidate[]> => {
  const root = storeDir();
  const plan: PruneCandidate[] = [];
  for (const source of await listDir(root)) {
    const dir = join(root, source.name);
    const children = source.isDirectory() ? await listDir(dir) : [];
    if (children.length === 0) {
      plan.push(await candidate(dir));
      continue;
    }
    for (const child of children) {
      const path = join(dir, child.name);
      if (!kept.has(path)) plan.push(await candidate(path));
    }
  }
  return plan;
};

export const deleteCandidate = async ({ path }: PruneCandidate): Promise<void> => {
  const dir = dirname(path);
  // A concurrent swap of a parent directory for a symlink must not redirect the delete out of the store.
  const resolved = join(await realpath(dir), basename(path));
  if (!isInside(resolved, await realpath(storeDir()))) {
    throw new Error(`refusing to delete ${path}: it resolves outside the store`);
  }
  await rm(path, { recursive: true, force: true });
  if (dir !== storeDir()) {
    await rmdir(dir).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT" && e.code !== "ENOTEMPTY") throw e;
    });
  }
};
