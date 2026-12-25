import type { InstalledSkill } from "../install/destination.ts";
import { pinnedRef } from "./coordinate.ts";
import type { DiscoveredSkill } from "./discover.ts";
import type { Source } from "./index.ts";
import type { Revision } from "./revision.ts";

// The skills of a source that share the name of a gone skill, at the revision that `nik add` opens.
export interface Namesakes {
  paths: string[];
  // Set for a pinned skill: what follows @ in the coordinate.
  ref?: string;
}

export type FindNamesakes = (
  skill: InstalledSkill,
  source: Source,
  upstream: Revision,
) => Promise<Namesakes>;

const discoverAt = async (
  source: Source,
  root: string,
  ref: string | undefined,
): Promise<DiscoveredSkill[]> => {
  if (source.kind === "local") return source.discover(undefined, root);
  return source.discover((await source.resolve(ref)).commit, root);
};

// One finder serves a whole run, so all gone skills of a source share one search and its fetch.
export const namesakeFinder = (): FindNamesakes => {
  const searches = new Map<string, Promise<DiscoveredSkill[]>>();
  const search = (
    source: Source,
    root: string,
    ref: string | undefined,
  ): Promise<DiscoveredSkill[]> => {
    const key = JSON.stringify([source.id, root, ref]);
    // The skill is gone whether or not the search works, so a failure finds nothing.
    const found = searches.get(key) ?? discoverAt(source, root, ref).catch(() => []);
    searches.set(key, found);
    return found;
  };

  return async (skill, source, upstream) => {
    const local = source.kind === "local";
    // A local source id is the project or the whole disk. Only its discovery root bounds a search.
    if (local && !skill.root) return { paths: [] };
    const ref =
      !local && skill.track === "pin" ? pinnedRef(upstream.pinnedAs, upstream.commit) : undefined;
    const skills = await search(source, local ? skill.root! : "", ref);
    const paths = skills
      .filter(({ name, path }) => name === skill.name && path !== skill.path)
      .map(({ path }) => path);
    return { paths, ...(ref === undefined ? {} : { ref }) };
  };
};
