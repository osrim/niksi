import type { Scope } from "../paths.ts";
import { slugifySkillName } from "../skill/name.ts";
import { parseCoordinate } from "./coordinate.ts";
import { discoveryCoordinate, type Source } from "./index.ts";
import { openCoordinate, type ListedSkill, type Listing } from "./listing.ts";

// What to type after `nik add`. Without a skill, nothing typed selects the wanted one for sure.
export interface AddTarget {
  coordinate: string;
  skill?: ListedSkill;
}

export interface WantedSkill {
  name: string;
  path?: string | undefined;
  pinned?: string | undefined;
}

const readsBack = (source: Source, ref: string): boolean => {
  try {
    const parsed = parseCoordinate(`${source.id}@${ref}`);
    return parsed.repo === source.id && parsed.ref === ref;
  } catch {
    return false;
  }
};

const selected = (listing: Listing, typed: string): ListedSkill | undefined => {
  const selection = listing.select([typed]);
  return selection.kind === "selected" ? selection.skills[0] : undefined;
};

const findSkill = (listing: Listing, { name, path }: WantedSkill): ListedSkill | undefined => {
  if (path === undefined) return selected(listing, slugifySkillName(name));
  const skill = listing.offered.find((offered) => offered.path === path) ?? selected(listing, path);
  if (skill?.path !== path) return undefined;
  return selected(listing, skill.selector)?.path === path ? skill : undefined;
};

const openTarget = async (
  source: Source,
  coordinate: string,
  wanted: WantedSkill,
  scope: Scope,
): Promise<AddTarget> => {
  const { listing } = await openCoordinate(source, parseCoordinate(coordinate), scope);
  const skill = findSkill(listing, wanted);
  return { coordinate, ...(skill === undefined ? {} : { skill }) };
};

// Opens the source the way `nik add` does, so a skill in the result is one that `nik add` selects.
export const addTarget = async (
  source: Source,
  wanted: WantedSkill,
  scope: Scope,
): Promise<AddTarget> => {
  const { path, pinned } = wanted;
  const rev = await source.resolve(pinned);
  const ref = pinned === undefined || readsBack(source, pinned) ? pinned : rev.commit;
  const target = await openTarget(
    source,
    ref === undefined ? source.id : `${source.id}@${ref}`,
    wanted,
    scope,
  );
  if (target.skill !== undefined || !path) return target;
  // Discovery skips some directories, such as hidden ones. A tree URL searches the skill's own.
  const tree = discoveryCoordinate({
    source: source.id,
    root: path,
    ...rev,
    ...(pinned === undefined ? {} : { pinnedAs: pinned }),
  });
  if (tree === undefined) return target;
  const rooted = await openTarget(source, tree, wanted, scope);
  return rooted.skill === undefined ? target : rooted;
};
