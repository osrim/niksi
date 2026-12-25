import { lstat, readdir, readFile, readlink, realpath, stat } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import type { Scope } from "../paths.ts";
import { isSymlink, readDirFiles, type SkillFile } from "../skill/files.ts";
import { integrityOf } from "../skill/integrity.ts";
import { localSourcePath, recordedPaths, type InstalledSkill } from "./destination.ts";
import { directoryState, recordOf } from "./install-record.ts";
import { storedFiles } from "./store.ts";
import { isInside, realpathOrNearest } from "./target.ts";

export type Verdict =
  | { kind: "goes" }
  // Nothing else has these files. `outdated` when the source has other content by now.
  | { kind: "only-copy"; folders: string[]; outdated: boolean }
  // `inside` is the folder of a skill that someone put there.
  | { kind: "holds-skill"; folders: string[]; inside: string };

type Recorded = Pick<InstalledSkill, "name" | "source" | "path" | "integrity">;

interface Going {
  scope: Scope;
  folders: string[];
  // The user chose to delete an only copy, or the same source gives the next version.
  replaceable?: boolean;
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
export const innermostFirst = async <T>(
  items: T[],
  foldersIn: (item: T) => Promise<string[]>,
): Promise<T[]> => {
  const depths = new Map<T, number>();
  for (const item of items) {
    const real = await Promise.all((await foldersIn(item)).map(realpathOrNearest));
    depths.set(item, Math.max(0, ...real.map((path) => path.split(sep).length)));
  }
  return items.toSorted((a, b) => depths.get(b)! - depths.get(a)!);
};

const leadsInto = async (path: string, roots: string[]): Promise<boolean> => {
  const real = await realpath(path).catch(() => undefined);
  return real !== undefined && roots.some((root) => isInside(real, root));
};

const holds = (dir: string, { path, content, mode }: SkillFile): Promise<boolean> => {
  const file = join(dir, path);
  const found = isSymlink(mode) ? readlink(file, { encoding: "buffer" }) : readFile(file);
  return found.then(
    (now) => content.equals(now),
    () => false,
  );
};

// Whether a local source still has the skill in files of its own.
const sourceState = async (
  source: string,
  folders: string[],
  files: SkillFile[],
): Promise<"has-it" | "outdated" | "none"> => {
  const roots = await Promise.all(folders.map(realpathOrNearest));
  const skillFile = await stat(join(source, "SKILL.md")).catch(() => undefined);
  if (!skillFile?.isFile() || (await leadsInto(source, roots))) return "none";
  for (const { path } of files) if (await leadsInto(join(source, path), roots)) return "none";
  const held = await Promise.all(files.map((file) => holds(source, file)));
  return held.every(Boolean) ? "has-it" : "outdated";
};

const onlyCopyOf = async (skill: Recorded, folders: string[]): Promise<Verdict | undefined> => {
  const source = localSourcePath(skill);
  if (source === undefined) return undefined;
  for (const folder of folders) {
    const files = await readDirFiles(folder);
    const state = await sourceState(source, folders, files);
    if (state === "none") return { kind: "only-copy", folders, outdated: false };
    // An edited folder no longer is what the source once had, so its edits get the usual warning.
    if (state === "outdated" && integrityOf(files) === skill.integrity) {
      return { kind: "only-copy", folders, outdated: true };
    }
  }
  return undefined;
};

const skillFilesBelow = async (dir: string, below = ""): Promise<string[]> => {
  const found: string[] = [];
  for (const entry of await readdir(join(dir, below), { withFileTypes: true })) {
    const path = join(below, entry.name);
    if (entry.isDirectory()) found.push(...(await skillFilesBelow(dir, path)));
    else if (entry.name === "SKILL.md" && below !== "") found.push(path);
  }
  return found;
};

const skillInside = async (
  { name, source, integrity }: Recorded,
  scope: Scope,
  folder: string,
): Promise<string | undefined> => {
  const found = await skillFilesBelow(folder);
  if (found.length === 0) return undefined;
  if ((await directoryState(scope, await recordOf(scope, name), folder)) === "unchanged") {
    return undefined;
  }
  const now = await readDirFiles(folder);
  const recorded =
    integrityOf(now) === integrity ? now : await storedFiles(source, name, integrity);
  const shipped = new Set(recorded.map(({ path }) => path));
  const other = found.find((path) => !shipped.has(path));
  return other === undefined ? undefined : join(folder, dirname(other));
};

// Asked right before folders of a skill are deleted or replaced. It looks only at these folders and
// at the source of their content, so it needs no knowledge of other skills.
export const canGo = async (
  skill: Recorded,
  { scope, folders, replaceable = false }: Going,
): Promise<Verdict> => {
  const only = replaceable ? undefined : await onlyCopyOf(skill, folders);
  if (only !== undefined) return only;
  for (const folder of folders) {
    const inside = await skillInside(skill, scope, folder);
    if (inside !== undefined) return { kind: "holds-skill", folders, inside };
  }
  return { kind: "goes" };
};
