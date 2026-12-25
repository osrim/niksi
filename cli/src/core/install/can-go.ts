import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { canonicalDir, type Scope } from "../paths.ts";
import { isSkillContent, readDirFiles } from "../skill/files.ts";
import { integrityOf } from "../skill/integrity.ts";
import { AGENT_IDS, skillsDir } from "./agents.ts";
import { localSourcePath, recordedPaths, type InstalledSkill } from "./destination.ts";
import { originOf, type Origin } from "./install-record.ts";
import { storedFiles } from "./store.ts";
import { isInside, realpathOrNearest } from "./target.ts";

export type Verdict =
  | { kind: "goes" }
  // The skill has no source of its own elsewhere.
  | { kind: "only-copy"; folders: string[] }
  // `inside` is the folder of a skill that someone put there.
  | { kind: "holds-skill"; folders: string[]; inside: string };

// What the lockfile says. It decides only for a folder that the install record does not know.
type Recorded = Pick<InstalledSkill, "name" | "source" | "path" | "integrity">;

interface Going {
  scope: Scope;
  folders: string[];
  // The user chose to delete an only copy.
  purged?: boolean;
  // What replaces the folders. The next version from the same source is no loss.
  next?: Pick<Origin, "source" | "path">;
  // Folders inside these ones that go first.
  aside?: string[];
}

// A link holds no files, so removing one loses none.
export const foldersOf = async (skill: InstalledSkill, scope: Scope): Promise<string[]> => {
  if (skill.disabled === true) return [];
  const folders: string[] = [];
  for (const path of await recordedPaths(skill, scope)) {
    if ((await lstat(path).catch(() => undefined))?.isDirectory()) folders.push(path);
  }
  return folders;
};

// A folder inside another goes first, so the outer one is judged by what is left in it.
export const innermostFirst = async (
  skills: InstalledSkill[],
  scope: Scope,
): Promise<InstalledSkill[]> => {
  const depths = new Map<string, number>();
  for (const skill of skills) {
    const real = await Promise.all((await foldersOf(skill, scope)).map(realpathOrNearest));
    depths.set(skill.name, Math.max(0, ...real.map((path) => path.split(sep).length)));
  }
  return skills.toSorted((a, b) => depths.get(b.name)! - depths.get(a.name)!);
};

const leadsInto = async (path: string, roots: string[]): Promise<boolean> => {
  const real = await realpath(path).catch(() => undefined);
  return real !== undefined && roots.some((root) => isInside(real, root));
};

const isUnder = async (folder: string, aside: string[]): Promise<(path: string) => boolean> => {
  const real = await realpathOrNearest(folder);
  const roots = await Promise.all(aside.map(realpathOrNearest));
  return (path) => roots.some((root) => isInside(join(real, path), root));
};

// Links of the source itself, not of the skills that are installed below it.
const linksOf = async (source: string, roots: string[]): Promise<string[]> => {
  const installs: string[] = [];
  for (const scope of ["project", "global"] as const) {
    installs.push(canonicalDir(scope), ...AGENT_IDS.map((agent) => skillsDir(scope, agent)));
  }
  const skipped = new Set([...roots, ...(await Promise.all(installs.map(realpathOrNearest)))]);
  const links: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) links.push(path);
      else if (entry.isDirectory() && isSkillContent(entry.name)) {
        if (!skipped.has(await realpath(path))) await walk(path);
      }
    }
  };
  await walk(source);
  return links;
};

// A local source elsewhere is where its author works, so the installed folder is a copy of it, also
// after the source changed.
const isOnlyCopy = async (origin: Origin, folders: string[]): Promise<boolean> => {
  const source = localSourcePath(origin);
  if (source === undefined) return false;
  const skillFile = join(source, "SKILL.md");
  if (!(await stat(skillFile).catch(() => undefined))?.isFile()) return true;
  const roots = await Promise.all(folders.map(realpathOrNearest));
  for (const path of [source, skillFile]) if (await leadsInto(path, roots)) return true;
  for (const link of await linksOf(source, roots)) if (await leadsInto(link, roots)) return true;
  return false;
};

const filesBelow = async (dir: string, below = ""): Promise<string[]> => {
  const found: string[] = [];
  for (const entry of await readdir(join(dir, below), { withFileTypes: true })) {
    const path = join(below, entry.name);
    if (entry.isDirectory()) found.push(...(await filesBelow(dir, path)));
    else found.push(path);
  }
  return found;
};

const skillInside = async (
  name: string,
  { source, integrity }: Origin,
  folder: string,
  aside: string[],
): Promise<string | undefined> => {
  const goesFirst = await isUnder(folder, aside);
  const found = (await filesBelow(folder)).filter(
    (path) => basename(path) === "SKILL.md" && path !== "SKILL.md" && !goesFirst(path),
  );
  if (found.length === 0) return undefined;
  const now = await readDirFiles(folder);
  const recorded =
    integrityOf(now) === integrity ? now : await storedFiles(source, name, integrity);
  // The store is a cache on disk, so a changed entry says nothing about what was shipped.
  const isIntact = integrityOf(recorded) === integrity;
  const shipped = new Set(isIntact ? recorded.map(({ path }) => path) : []);
  const other = found.find((path) => !shipped.has(path));
  return other === undefined ? undefined : join(folder, dirname(other));
};

const isSameSource = (origin: Origin, next: Going["next"]): boolean =>
  origin.source === next?.source && origin.path === next.path;

// Asked right before folders of a skill are deleted or replaced. It looks only at these folders and
// at the source of their content, so it needs no knowledge of other skills. What wrote a folder
// decides, not what the lockfile says now.
export const canGo = async (
  skill: Recorded,
  { scope, folders, purged = false, next, aside = [] }: Going,
): Promise<Verdict> => {
  const origins = await Promise.all(
    folders.map(async (folder) => (await originOf(scope, skill.name, folder)) ?? skill),
  );
  for (const origin of origins) {
    if (purged || isSameSource(origin, next)) continue;
    if (await isOnlyCopy(origin, folders)) return { kind: "only-copy", folders };
  }
  for (const [index, folder] of folders.entries()) {
    const inside = await skillInside(skill.name, origins[index]!, folder, aside);
    if (inside !== undefined) return { kind: "holds-skill", folders, inside };
  }
  return { kind: "goes" };
};

// Also counts what integrity skips, such as a `.git`, because a deletion takes it along.
const hasEdits = async (
  skill: InstalledSkill,
  scope: Scope,
  folder: string,
  aside: string[],
): Promise<boolean> => {
  const { integrity } = (await originOf(scope, skill.name, folder)) ?? skill;
  const goesFirst = await isUnder(folder, aside);
  const files = (await readDirFiles(folder)).filter(({ path }) => !goesFirst(path));
  if (integrityOf(files) !== integrity) return true;
  return (await filesBelow(folder)).some((path) => !isSkillContent(path) && !goesFirst(path));
};

const isEdited = async (
  skill: InstalledSkill,
  scope: Scope,
  folders: string[],
  aside: string[] = [],
): Promise<boolean> => {
  for (const folder of folders) if (await hasEdits(skill, scope, folder, aside)) return true;
  return false;
};

// What a run can tell the user about a skill before it asks.
export type Inspection =
  | { verdict: Verdict; folders: string[]; onlyCopy: boolean; edited: boolean }
  // The folder can't be judged, so it stays.
  | { error: unknown };

// Looks at a whole batch before the first deletion. A skill in the batch that can go is not a reason
// to keep the folder around it, and not an edit of that folder.
export const inspectAll = async (
  skills: InstalledSkill[],
  scope: Scope,
  purged: string[],
): Promise<Map<string, Inspection>> => {
  const seen = new Map<string, Inspection>();
  const aside: string[] = [];
  for (const skill of await innermostFirst(skills, scope)) {
    try {
      const folders = await foldersOf(skill, scope);
      const going = { scope, folders, aside: [...aside] };
      const kept = await canGo(skill, going);
      const isPurged = purged.includes(skill.name);
      const verdict = isPurged ? await canGo(skill, { ...going, purged: true }) : kept;
      const edited = await isEdited(skill, scope, folders, going.aside);
      seen.set(skill.name, { verdict, folders, onlyCopy: kept.kind === "only-copy", edited });
      if (verdict.kind === "goes") aside.push(...folders);
    } catch (error) {
      seen.set(skill.name, { error });
    }
  }
  return seen;
};

// The last look, when the turn of a skill comes. A run may keep more than it said, but never delete
// more: `changed` is for a folder that could go now, which the user was not told.
export const lookAgain = async (
  skill: InstalledSkill,
  scope: Scope,
  { seen, purged = false }: { seen: Inspection; purged?: boolean },
): Promise<Verdict | { kind: "changed" }> => {
  if ("error" in seen) throw seen.error;
  const folders = await foldersOf(skill, scope);
  const verdict = await canGo(skill, { scope, folders, purged });
  if (verdict.kind !== "goes") return verdict;
  const wasTold =
    seen.verdict.kind === "goes" && (seen.edited || !(await isEdited(skill, scope, folders)));
  return wasTold ? verdict : { kind: "changed" };
};
