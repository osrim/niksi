import { MODE_GITLINK, isSkillContent, type SkillFile } from "../skill/files.ts";
import {
  hasTree,
  invalidPathError,
  lsTreeEntries,
  readBlobs,
  type FetchProgress,
  type TreeEntry,
} from "./git.ts";
import type { SkillContent, SkillRead } from "./index.ts";

const pathInSkill = (entry: TreeEntry, skill: string): string =>
  entry.path.slice(skill ? skill.length + 1 : 0);

// A name that is not UTF-8 can't be written as it is, so a skill that holds one is never read.
const entriesOf = (entries: TreeEntry[], commit: string, skill: string): TreeEntry[] | Error => {
  const inSkill = entries.filter((entry) => skill === "" || entry.path.startsWith(`${skill}/`));
  if (inSkill.some(({ invalid }) => invalid)) {
    return invalidPathError(commit);
  }
  return inSkill.filter(
    (entry) => entry.mode !== MODE_GITLINK && isSkillContent(pathInSkill(entry, skill)),
  );
};

const listAt = async (
  clone: string,
  commit: string,
  paths: string[],
): Promise<(TreeEntry[] | Error)[]> => {
  try {
    const entries = await lsTreeEntries(clone, commit, ...paths);
    if (entries.length > 0 || paths.length === 1 || !(await hasTree(clone, commit))) {
      return paths.map((path) => entriesOf(entries, commit, path));
    }
  } catch (error) {
    if (paths.length === 1) return [error as Error];
  }
  // One path that Git refuses, such as `../stale`, stops the whole list, so each skill gets its own.
  return (await Promise.all(paths.map((path) => listAt(clone, commit, [path])))).flat();
};

// Asks Git once per commit, so a commit that upstream lost costs one lookup.
const listSkills = async (
  clone: string,
  contents: SkillContent[],
): Promise<Map<SkillContent, TreeEntry[] | Error>> => {
  const listed = new Map<SkillContent, TreeEntry[] | Error>();
  await Promise.all(
    [...Map.groupBy(contents, ({ commit }) => commit)].map(async ([commit, skills]) => {
      const lists = commit
        ? await listAt(
            clone,
            commit,
            skills.map(({ path }) => path),
          )
        : skills.map(() => new Error("git source: no commit to read"));
      for (const [index, skill] of skills.entries()) listed.set(skill, lists[index]!);
    }),
  );
  return listed;
};

const oidsOf = (entries: TreeEntry[]): string[] => entries.map(({ oid }) => oid);

const readContents = async (
  clone: string,
  skills: TreeEntry[][],
  onProgress?: FetchProgress,
): Promise<(Buffer[] | Error)[]> => {
  try {
    const blobs = await readBlobs(clone, skills.flatMap(oidsOf), onProgress);
    let start = 0;
    return skills.map(({ length }) => blobs.slice(start, (start += length)));
  } catch (error) {
    if (skills.length === 1) return [error as Error];
  }
  // One broken file fails the whole request, so each skill is read alone and only its own fails.
  const read: (Buffer[] | Error)[] = [];
  for (const oids of skills.map(oidsOf)) {
    read.push(await readBlobs(clone, oids).catch((error: Error) => error));
  }
  return read;
};

// The files of each skill, in the order asked, or why that skill can't be read. A commit or a path
// that the clone can't find has no files. One fetch gets the files of all skills.
export const readSkills = async (
  clone: string,
  contents: SkillContent[],
  onProgress?: FetchProgress,
): Promise<SkillRead[]> => {
  const listed = await listSkills(clone, contents);
  const found = [...listed].flatMap(([content, entries]) =>
    entries instanceof Error ? [] : [{ content, entries }],
  );
  const blobs = await readContents(
    clone,
    found.map(({ entries }) => entries),
    onProgress,
  );
  const read = new Map<SkillContent, SkillRead>();
  for (const [index, { content, entries }] of found.entries()) {
    const result = blobs[index]!;
    read.set(
      content,
      result instanceof Error
        ? result
        : entries.map((entry, file): SkillFile => ({
            path: pathInSkill(entry, content.path),
            content: result[file]!,
            mode: entry.mode,
          })),
    );
  }
  return contents.map((content) => read.get(content) ?? (listed.get(content) as Error));
};
