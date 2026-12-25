import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { git } from "../source/git.ts";
import { readRecord, wroteLink } from "./install-record.ts";
import { AGENT_IDS } from "./agents.ts";
import { linkedAgents, skillPath } from "./link.ts";
import { placementOf, readLock } from "./lockfile.ts";
import { installedSkills } from "./destination.ts";
import { projectRoot } from "../paths.ts";
import { present } from "./target.ts";

const BLOCK_BEGIN = "# >>> niksi: managed skill links (rebuilt by `nik install`)";
const BLOCK_END = "# <<< niksi";

const stripBlock = (text: string): string => {
  const lines = text.split("\n");
  const start = lines.indexOf(BLOCK_BEGIN);
  let kept = lines;
  if (start !== -1) {
    const end = lines.indexOf(BLOCK_END, start);
    kept = [...lines.slice(0, start), ...(end === -1 ? [] : lines.slice(end + 1))];
  }
  const joined = kept.join("\n").replace(/\n+$/u, "");
  return joined === "" ? "" : `${joined}\n`;
};

const blockPatterns = (text: string): string[] => {
  const lines = text.split("\n");
  const start = lines.indexOf(BLOCK_BEGIN);
  if (start === -1) return [];
  const end = lines.indexOf(BLOCK_END, start);
  return lines.slice(start + 1, end === -1 ? undefined : end).filter(Boolean);
};

const replaceBlock = (current: string, patterns: string[]): string => {
  const kept = stripBlock(current);
  if (patterns.length === 0) return kept;
  const block = [BLOCK_BEGIN, ...patterns, BLOCK_END].join("\n");
  return `${kept}${kept === "" ? "" : "\n"}${block}\n`;
};

const excludeFile = async (root: string): Promise<string | null> => {
  const result = await git(["rev-parse", "--git-path", "info/exclude"], root);
  if (result.code !== 0) return null;
  return isAbsolute(result.out) ? result.out : join(root, result.out);
};

const managedLinks = async (): Promise<string[]> => {
  const paths: string[] = [];
  // A disabled skill gave up its location, so whatever is there now stays visible to Git.
  const enabled = installedSkills(await readLock("project")).filter(
    (skill) => skill.disabled !== true,
  );
  for (const skill of enabled) {
    if (placementOf(skill).kind !== "link") continue;
    for (const agent of await linkedAgents(skill.name, "project")) {
      paths.push(skillPath(skill.name, "project", agent));
    }
  }
  // Links niksi made for a leftover that `install` kept.
  for (const record of Object.values(await readRecord("project"))) {
    if (enabled.some((skill) => skill.name === record.name)) continue;
    for (const agent of AGENT_IDS) {
      const path = skillPath(record.name, "project", agent);
      if (await wroteLink("project", record, path)) paths.push(path);
    }
  }
  return paths;
};

const managedPatterns = async (toplevel: string): Promise<string[]> =>
  (await managedLinks())
    .map((path) => relative(toplevel, path))
    .filter((path) => !path.startsWith("..") && !isAbsolute(path));

const siblingWorktreePatterns = async (
  root: string,
  toplevel: string,
  existingPatterns: string[],
): Promise<string[]> => {
  if (existingPatterns.length === 0) return [];
  const result = await git(["worktree", "list", "--porcelain"], root);
  if (result.code !== 0) return [];
  const currentWorktree = await realpath(toplevel).catch(() => toplevel);
  const siblingWorktrees: string[] = [];
  for (const line of result.out.split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    const dir = line.slice("worktree ".length);
    const worktree = await realpath(dir).catch(() => dir);
    if (worktree !== currentWorktree) siblingWorktrees.push(worktree);
  }
  return existingPatterns.filter((pattern) =>
    siblingWorktrees.some((worktree) => existsSync(join(worktree, pattern))),
  );
};

interface ExcludeSync {
  previous: string[];
  patterns: string[];
  // No longer hidden, but still on disk.
  kept: string[];
  changed: boolean;
}

const NO_SYNC: ExcludeSync = { previous: [], patterns: [], kept: [], changed: false };

export const syncExcludes = async (): Promise<ExcludeSync> => {
  const root = projectRoot();
  const file = await excludeFile(root);
  if (!file) return NO_SYNC;
  const toplevel = await git(["rev-parse", "--show-toplevel"], root);
  if (toplevel.code !== 0) return NO_SYNC;

  const current = await readFile(file, "utf8").catch(() => "");
  const previous = blockPatterns(current);
  const own = await managedPatterns(toplevel.out);
  const sibling = await siblingWorktreePatterns(
    root,
    toplevel.out,
    previous.filter((pattern) => !own.includes(pattern)),
  );
  const patterns = [...own, ...sibling].toSorted();
  const kept = previous.filter(
    (pattern) => !patterns.includes(pattern) && present(join(toplevel.out, pattern)),
  );
  const next = replaceBlock(current, patterns);
  if (next === current) return { previous, patterns, kept, changed: false };
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, next);
  return { previous, patterns, kept, changed: true };
};
