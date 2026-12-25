import type { BigIntStats } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";
import { canonicalDir, type Scope } from "../paths.ts";
import { AGENT_IDS } from "./agents.ts";
import { canonicalPath, prepareOwnDir, skillPath } from "./link.ts";
import { INTEGRITY, isLockfileName, skillTable, type Placement } from "./lockfile.ts";
import { pathCopyTarget } from "./path-copy.ts";

// What niksi last wrote for one skill in this checkout.
export interface RecordedSkill {
  integrity: string;
  // Empty for a local source, which has no revision.
  label: string;
  placement: Placement;
  // Inode numbers of the skill directories that niksi created. A record that came from somewhere
  // else, such as a commit, can't know them.
  created: string[];
}

export type InstallRecord = Record<string, RecordedSkill>;

const AgentsSchema = z.array(z.enum(AGENT_IDS)).max(AGENT_IDS.length);

const SkillSchema = z.object({
  integrity: z.string().regex(INTEGRITY),
  label: z.string(),
  placement: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("link"), agents: AgentsSchema }),
    z.object({ kind: z.literal("agent-copy"), agents: AgentsSchema }),
    z.object({ kind: z.literal("path-copy"), copyPath: z.string() }),
  ]),
  // One per place, so a planted record can't list every number there is.
  created: z.array(z.string().regex(/^\d+$/u)).max(AGENT_IDS.length),
});

const RecordSchema = z.object({ version: z.literal(1), skills: z.record(z.string(), z.unknown()) });

export const lstatOf = (path: string): Promise<BigIntStats | undefined> =>
  lstat(path, { bigint: true }).catch(() => undefined);

const ownDir = (scope: Scope): string => dirname(canonicalDir(scope));

const recordPath = (scope: Scope): string => join(ownDir(scope), "installed.json");

// A symlink here, which a repository can commit, would send reads, writes, and deletions elsewhere.
const holdsRecord = async (scope: Scope): Promise<boolean> => {
  const [own, canonical, file] = await Promise.all(
    [ownDir(scope), canonicalDir(scope), recordPath(scope)].map(lstatOf),
  );
  return (
    !(scope === "project" && own?.isSymbolicLink()) &&
    !canonical?.isSymbolicLink() &&
    (file === undefined || file.isFile())
  );
};

// A record that can't be read counts as no record, and the next write replaces it.
export const readRecord = async (scope: Scope): Promise<InstallRecord> => {
  const record = skillTable<RecordedSkill>();
  if (!(await holdsRecord(scope))) return record;
  const text = await readFile(recordPath(scope), "utf8").catch(() => "");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return record;
  }
  if (!RecordSchema.safeParse(raw).success) return record;
  // Zod drops a skill named `__proto__`, so the names come from the parsed JSON.
  for (const [name, value] of Object.entries((raw as { skills: object }).skills)) {
    const skill = SkillSchema.safeParse(value);
    if (isLockfileName(name) && skill.success) record[name] = skill.data;
  }
  return record;
};

// Losing a record costs a question at the next install, so it never fails a finished write.
const writeRecord = async (scope: Scope, skills: InstallRecord): Promise<void> => {
  if (!(await holdsRecord(scope))) return;
  try {
    await prepareOwnDir(scope);
    await writeFileAtomic(
      recordPath(scope),
      `${JSON.stringify({ version: 1, skills }, null, 2)}\n`,
    );
  } catch {}
};

// Every directory a placement writes. A link's one directory is its canonical copy.
export const placementDirs = async (
  name: string,
  scope: Scope,
  placement: Placement,
): Promise<string[]> => {
  if (placement.kind === "link") return [canonicalPath(name, scope)];
  if (placement.kind === "path-copy") return [await pathCopyTarget(name, placement.copyPath)];
  return placement.agents.map((agent) => skillPath(name, scope, agent));
};

export const recordSkill = async (
  scope: Scope,
  name: string,
  skill: Omit<RecordedSkill, "created">,
  written: string[],
): Promise<void> => {
  const record = await readRecord(scope);
  const before = record[name]?.created ?? [];
  const created = new Set<string>();
  for (const dir of await placementDirs(name, scope, skill.placement)) {
    const stats = await lstatOf(dir);
    if (!stats?.isDirectory()) continue;
    const inode = String(stats.ino);
    if (written.includes(dir) || before.includes(inode)) created.add(inode);
  }
  record[name] = { ...skill, created: [...created] };
  await writeRecord(scope, record);
};

export const forgetSkill = async (scope: Scope, name: string): Promise<void> => {
  const record = await readRecord(scope);
  if (record[name] === undefined) return;
  delete record[name];
  await writeRecord(scope, record);
};
