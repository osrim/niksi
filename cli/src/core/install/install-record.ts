import type { Stats } from "node:fs";
import { lstat, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";
import { canonicalDir, projectRoot, tildify, userHome, type Scope } from "../paths.ts";
import { holdsOnly } from "../skill/integrity.ts";
import { prepareOwnDir } from "./link.ts";
import { INTEGRITY, isLockfileName, skillTable, type LockEntry } from "./lockfile.ts";
import { identityOf, realpathOrNearest, sameIdentity, type Identity } from "./target.ts";

// One directory or link that niksi wrote in this checkout. A record that came from somewhere else,
// such as a commit, can't know the identity. Only the proof of a directory has an integrity.
const ProofSchema = z.object({
  path: z.string(),
  inode: z.string(),
  born: z.string(),
  integrity: z.string().regex(INTEGRITY).optional(),
  // The source and path of the skill, as in the lockfile entry that this directory was written for.
  from: z.object({ source: z.string(), path: z.string() }).optional(),
});

const RecordSchema = z.object({
  version: z.literal(1),
  scope: z.enum(["project", "global"]),
  name: z.string().refine(isLockfileName),
  // Empty for a local source, which has no revision.
  label: z.string(),
  // As in the lockfile entry.
  copy: z.literal(true).optional(),
  copyPath: z.string().optional(),
  written: z.array(ProofSchema),
});

type Proof = z.infer<typeof ProofSchema>;
export type RecordedSkill = z.infer<typeof RecordSchema>;

const recordDir = (scope: Scope): string => join(dirname(canonicalDir(scope)), "installed");

const recordPath = (scope: Scope, name: string): string => join(recordDir(scope), `${name}.json`);

const statsOf = (path: string): Promise<Stats | undefined> =>
  lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return undefined;
    throw e;
  });

// A symlink here, which a repository can commit, would send reads, writes, and deletions elsewhere.
const isReachable = async (scope: Scope): Promise<boolean> => {
  const own = scope === "project" ? [dirname(canonicalDir(scope))] : [];
  const stats = await Promise.all([...own, canonicalDir(scope), recordDir(scope)].map(statsOf));
  return !stats.some((entry) => entry?.isSymbolicLink());
};

const parsed = (text: string): RecordedSkill | undefined => {
  try {
    return RecordSchema.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
};

// `null` for a file that this scope can't use: an unknown format, or a record of the other scope,
// which can share the folder. It is left as it is, and proves nothing.
const readFileOf = async (
  scope: Scope,
  name: string,
): Promise<RecordedSkill | null | undefined> => {
  if (!(await isReachable(scope))) return null;
  const path = recordPath(scope, name);
  const stats = await statsOf(path);
  if (stats === undefined) return undefined;
  const record = stats.isFile() ? parsed(await readFile(path, "utf8")) : undefined;
  if (record?.scope !== scope || (scope === "global" && record.copyPath !== undefined)) return null;
  return record;
};

export const recordOf = async (scope: Scope, name: string): Promise<RecordedSkill | undefined> => {
  const record = await readFileOf(scope, name).catch(() => undefined);
  return record?.name === name ? record : undefined;
};

export const readRecord = async (scope: Scope): Promise<Record<string, RecordedSkill>> => {
  const records = skillTable<RecordedSkill>();
  for (const file of (await readdir(recordDir(scope)).catch(() => [])).toSorted()) {
    const name = basename(file, ".json");
    const record = await recordOf(scope, name);
    if (record && file === `${name}.json`) records[name] = record;
  }
  return records;
};

const baseOf = (scope: Scope): Promise<string> =>
  realpathOrNearest(scope === "project" ? projectRoot() : userHome());

// A link in an agent directory can make two paths one place, and each place has one proof.
const provenPath = async (scope: Scope, path: string): Promise<string> =>
  relative(await baseOf(scope), join(await realpathOrNearest(dirname(path)), basename(path)));

export interface WrittenPlace {
  path: string;
  identity: Identity | undefined;
  // The content of a directory. A link has none.
  integrity?: string | undefined;
}

// Each skill has its own file, so parallel runs never write over each other's skills. Losing a new
// proof costs a question at the next install, so it never fails a finished write.
export const recordSkill = async (
  scope: Scope,
  name: string,
  label: string,
  entry: Partial<Pick<LockEntry, "source" | "path" | "integrity" | "copy" | "copyPath">>,
  written: WrittenPlace[],
): Promise<void> => {
  try {
    const before = await readFileOf(scope, name);
    if (before === null) return;
    const proofs = new Map<string, Proof>();
    const { source, path: skillPath, copy, copyPath } = entry;
    const from = source === undefined ? {} : { from: { source, path: skillPath ?? "" } };
    for (const proof of before?.name === name ? before.written : []) {
      // The entry has this content too, so its source is as good, and the old one may be gone.
      const isSame = proof.integrity !== undefined && proof.integrity === entry.integrity;
      proofs.set(proof.path, isSame ? { ...proof, ...from } : proof);
    }
    for (const { path, identity, integrity } of written) {
      if (identity === undefined) continue;
      const place = await provenPath(scope, path);
      proofs.set(place, { path: place, ...identity, ...(integrity ? { integrity, ...from } : {}) });
    }
    const skill = { version: 1, scope, name, label, copy, copyPath };
    const record = { ...skill, written: [...proofs.values()] };
    await prepareOwnDir(scope);
    await mkdir(recordDir(scope), { recursive: true });
    await writeFileAtomic(recordPath(scope, name), `${JSON.stringify(record, null, 2)}\n`);
  } catch {}
};

// For files that become the user's own. An old proof that stays would let a later run replace them,
// so this throws when it can't delete the record.
export const endProofs = async (scope: Scope, name: string): Promise<void> => {
  const path = recordPath(scope, name);
  try {
    if (await readFileOf(scope, name)) await rm(path, { force: true });
  } catch (e) {
    throw new Error(`cannot delete ${tildify(path)}: ${(e as Error).message}`, { cause: e });
  }
};

// For files that stay when their entry goes. A record that this version can't see or read may still
// hold their proof, and a later run that can would delete them, so this throws for one too.
export const retireProofs = async (scope: Scope, name: string): Promise<void> => {
  const path = recordPath(scope, name);
  if (!(await isReachable(scope))) {
    throw new Error(
      `cannot delete ${tildify(path)}: a folder on the way is a symlink\nPut the real folder there, or delete the symlink. Then run the command again.`,
    );
  }
  await endProofs(scope, name);
  const stats = await statsOf(path);
  if (stats === undefined || (stats.isFile() && parsed(await readFile(path, "utf8")))) return;
  throw new Error(
    `cannot delete ${tildify(path)}: this version of nik cannot read it\nDelete it yourself. Then run the command again.`,
  );
};

export const forgetSkill = async (scope: Scope, name: string): Promise<void> => {
  if ((await recordOf(scope, name)) === undefined) return;
  await rm(recordPath(scope, name), { force: true }).catch(() => undefined);
};

const proofAt = async (
  scope: Scope,
  record: RecordedSkill | undefined,
  path: string,
  at: string,
): Promise<Proof | undefined> => {
  const place = await provenPath(scope, path);
  const proof = record?.written.find((written) => written.path === place);
  return proof && sameIdentity(proof, await identityOf(at)) ? proof : undefined;
};

export interface Origin {
  source: string;
  path: string;
  integrity: string;
}

// What niksi wrote at `path`, when that directory is still there, edited or not. The lockfile can
// name another version or another source by now.
export const originOf = async (
  scope: Scope,
  name: string,
  path: string,
): Promise<Origin | undefined> => {
  const proof = await proofAt(scope, await recordOf(scope, name), path, path);
  return proof?.integrity && proof.from ? { ...proof.from, integrity: proof.integrity } : undefined;
};

// `unchanged` is the only state in which niksi replaces or removes files without a question.
export type DirectoryState = "unchanged" | "edited" | "not-created";

// Whether niksi wrote exactly this directory, and nobody changed it since. What is there now
// decides, not the record. `at` is where it is when it was set aside.
export const directoryState = async (
  scope: Scope,
  record: RecordedSkill | undefined,
  path: string,
  at = path,
): Promise<DirectoryState> => {
  const isDirectory = (await lstat(at).catch(() => undefined))?.isDirectory();
  const proof = isDirectory && (await proofAt(scope, record, path, at));
  if (!proof) return "not-created";
  return proof.integrity && (await holdsOnly(at, proof.integrity)) ? "unchanged" : "edited";
};

// Nothing can point an existing link elsewhere, so its identity proves its target too.
export const wroteLink = async (
  scope: Scope,
  record: RecordedSkill | undefined,
  path: string,
  at = path,
): Promise<boolean> => {
  const isLink = (await lstat(at).catch(() => undefined))?.isSymbolicLink() === true;
  return isLink && (await proofAt(scope, record, path, at)) !== undefined;
};

// Directories niksi wrote that are still there, edited or not. The recorded path is only a hint:
// the identity must match.
export const directoriesOf = async (scope: Scope, record: RecordedSkill): Promise<string[]> => {
  const paths: string[] = [];
  for (const proof of record.written) {
    const path = resolve(await baseOf(scope), proof.path);
    if (proof.integrity && sameIdentity(proof, await identityOf(path))) paths.push(path);
  }
  return paths;
};
