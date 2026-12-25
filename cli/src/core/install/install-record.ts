import { lstat, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";
import { canonicalDir, projectRoot, userHome, type Scope } from "../paths.ts";
import { holdsOnly } from "../skill/integrity.ts";
import { AGENT_IDS } from "./agents.ts";
import { prepareOwnDir } from "./link.ts";
import { INTEGRITY, isLockfileName, skillTable, type Placement } from "./lockfile.ts";
import { identityOf, realpathOrNearest, sameIdentity, type Identity } from "./target.ts";

// Proof that niksi wrote one directory or link in this checkout. A record that came from somewhere
// else, such as a commit, can't know the identity.
export type Proof = { path: string } & Identity &
  ({ kind: "directory"; integrity: string } | { kind: "link" });

export interface RecordedSkill {
  // Empty for a local source, which has no revision.
  label: string;
  placement: Placement;
  // Only what niksi wrote itself, so an adopted skill has none.
  written: Proof[];
}

export type InstallRecord = Record<string, RecordedSkill>;

const AgentsSchema = z.array(z.enum(AGENT_IDS)).max(AGENT_IDS.length);

const PROOF_FIELDS = {
  path: z.string(),
  inode: z.string(),
  born: z.string(),
};

const RecordSchema = z.object({
  version: z.literal(1),
  name: z.string().refine(isLockfileName),
  label: z.string(),
  placement: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("link"), agents: AgentsSchema }),
    z.object({ kind: z.literal("agent-copy"), agents: AgentsSchema }),
    z.object({ kind: z.literal("path-copy"), copyPath: z.string() }),
  ]),
  written: z.array(
    z.discriminatedUnion("kind", [
      z.object({
        ...PROOF_FIELDS,
        kind: z.literal("directory"),
        integrity: z.string().regex(INTEGRITY),
      }),
      z.object({ ...PROOF_FIELDS, kind: z.literal("link") }),
    ]),
  ),
});

type RecordFile = z.infer<typeof RecordSchema>;

const recordDir = (scope: Scope): string => join(dirname(canonicalDir(scope)), "installed");

const recordPath = (scope: Scope, name: string): string => join(recordDir(scope), `${name}.json`);

const isSymlink = async (path: string): Promise<boolean> =>
  (await lstat(path).catch(() => undefined))?.isSymbolicLink() === true;

// A symlink here, which a repository can commit, would send reads, writes, and deletions elsewhere.
const isReachable = async (scope: Scope): Promise<boolean> => {
  const own = scope === "project" ? [dirname(canonicalDir(scope))] : [];
  const links = await Promise.all([...own, canonicalDir(scope), recordDir(scope)].map(isSymlink));
  return !links.includes(true);
};

// `null` for a file that niksi can't read. It is left as it is, and proves nothing.
const readFileOf = async (path: string): Promise<RecordFile | null | undefined> => {
  const stats = await lstat(path).catch(() => undefined);
  if (stats === undefined) return undefined;
  if (!stats.isFile()) return null;
  try {
    return RecordSchema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return null;
  }
};

export const readRecord = async (scope: Scope): Promise<InstallRecord> => {
  const record = skillTable<RecordedSkill>();
  if (!(await isReachable(scope))) return record;
  for (const file of (await readdir(recordDir(scope)).catch(() => [])).toSorted()) {
    const skill = await readFileOf(join(recordDir(scope), file));
    if (skill && file === `${skill.name}.json`) record[skill.name] = skill;
  }
  return record;
};

export const recordOf = async (scope: Scope, name: string): Promise<RecordedSkill | undefined> => {
  if (!(await isReachable(scope))) return undefined;
  const skill = await readFileOf(recordPath(scope, name));
  return skill?.name === name ? skill : undefined;
};

// A link in an agent directory can make two paths one place, and each place has one proof.
const provenPath = async (scope: Scope, path: string): Promise<string> => {
  const base = await realpathOrNearest(scope === "project" ? projectRoot() : userHome());
  return relative(base, join(await realpathOrNearest(dirname(path)), basename(path)));
};

export interface WrittenPlace {
  path: string;
  identity: Identity | undefined;
  // The content of a directory. A link has none.
  integrity?: string | undefined;
}

const proofOf = async (
  scope: Scope,
  { path, identity, integrity }: WrittenPlace,
): Promise<Proof[]> => {
  if (identity === undefined) return [];
  const place = { path: await provenPath(scope, path), ...identity };
  return [integrity ? { ...place, kind: "directory", integrity } : { ...place, kind: "link" }];
};

// Each skill has its own file, so parallel runs never write over each other's skills. Losing a
// record costs a question at the next install, so it never fails a finished write.
export const recordSkill = async (
  scope: Scope,
  name: string,
  { label, placement }: Omit<RecordedSkill, "written">,
  // `null` when the files are the user's own, which also ends every earlier proof.
  written: WrittenPlace[] | null,
): Promise<void> => {
  const path = recordPath(scope, name);
  if (!(await isReachable(scope))) return;
  const before = await readFileOf(path);
  if (before === null) return;
  const proofs = new Map<string, Proof>();
  if (written !== null && before?.name === name) {
    for (const proof of before.written) proofs.set(proof.path, proof);
  }
  for (const place of written ?? []) {
    for (const proof of await proofOf(scope, place)) proofs.set(proof.path, proof);
  }
  const record: RecordFile = {
    version: 1,
    name,
    label,
    placement,
    written: [...proofs.values()],
  };
  try {
    await prepareOwnDir(scope);
    await mkdir(recordDir(scope), { recursive: true });
    await writeFileAtomic(path, `${JSON.stringify(record, null, 2)}\n`);
  } catch {}
};

export const forgetSkill = async (scope: Scope, name: string): Promise<void> => {
  if ((await recordOf(scope, name)) === undefined) return;
  await rm(recordPath(scope, name), { force: true }).catch(() => undefined);
};

// `unchanged` is the only state in which niksi replaces or removes files without a question.
export type PlaceState = "unchanged" | "edited" | "not-created";

// Whether niksi wrote exactly this directory or link, and nobody changed it since. `at` is where
// it is now, when it was set aside.
export const placeState = async (
  scope: Scope,
  skill: RecordedSkill | undefined,
  path: string,
  at = path,
): Promise<PlaceState> => {
  if (skill === undefined) return "not-created";
  const place = await provenPath(scope, path);
  const proof = skill.written.find((written) => written.path === place);
  if (!proof || !sameIdentity(proof, await identityOf(at))) return "not-created";
  // Nothing can point an existing link elsewhere, so its identity proves its target too.
  if (proof.kind === "link") return "unchanged";
  return (await holdsOnly(at, proof.integrity)) ? "unchanged" : "edited";
};
