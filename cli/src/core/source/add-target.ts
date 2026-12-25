import { basename } from "node:path";
import { slugifySkillName } from "../skill/name.ts";
import { parseCoordinate } from "./coordinate.ts";
import type { GitSource } from "./git-source.ts";
import { readSkillMd } from "./provenance.ts";

export interface AddTarget {
  // What to type after `nik add`.
  coordinate: string;
  selector: string;
  // The name `nik add` installs the skill under.
  name: string;
}

export interface WantedSkill {
  name: string;
  path?: string | undefined;
  pinned?: string | undefined;
}

const readsBack = (coordinate: string, repo: string, ref: string | undefined): boolean => {
  try {
    const parsed = parseCoordinate(coordinate);
    return parsed.repo === repo && parsed.ref === ref;
  } catch {
    return false;
  }
};

// Undefined unless `nik add` finds a skill at this path that declares this name, at the revision it
// would choose. After `matchSkill` read the path, the clone holds every file this needs.
export const addTarget = async (
  source: GitSource,
  { name, path, pinned }: WantedSkill,
): Promise<AddTarget | undefined> => {
  const coordinate = pinned === undefined ? source.id : `${source.id}@${pinned}`;
  if (path === undefined || !readsBack(coordinate, source.id, pinned)) return undefined;
  const { commit } = await source.resolve(pinned);
  if (!(await source.skillPaths(commit)).includes(path)) return undefined;
  if (readSkillMd(await source.fetchFiles(commit, path))["name"] !== name) return undefined;
  const slug = slugifySkillName(name);
  const selector = path || slug;
  return selector === "" ? undefined : { coordinate, selector, name: slug || basename(path) };
};
