import { basename, join } from "node:path";
import { findMentions, type BatchSkill } from "../skill/deps.ts";
import type { Scope } from "../paths.ts";
import { nearest } from "../suggest.ts";
import type { Coordinate } from "./coordinate.ts";
import { CONVENTIONAL_LAYOUT, PLUGIN_LAYOUT, type DiscoveredSkill } from "./discover.ts";
import type { Source } from "./index.ts";
import type { Revision } from "./revision.ts";

export interface ListedSkill extends DiscoveredSkill {
  // What a person types after the coordinate to select this skill.
  selector: string;
}

export type Refusal =
  | { kind: "alone"; paths: string[] }
  | { kind: "shared"; names: string[]; selectors: string[] }
  | { kind: "unknown"; typed: string[]; guesses: string[]; selectors: string[] }
  | { kind: "same-name"; name: string; paths: string[] };

export interface Selected {
  kind: "selected";
  // A shadowed skill comes with a listing of its own, whose discovery root is its path.
  listing: Listing;
  skills: ListedSkill[];
}

// A skill that a batch mentions and does not hold. Several skills mean that they share the name,
// and that a person has to choose one.
export interface Dependency {
  key: string;
  name: string;
  skills: ListedSkill[];
  from: string;
  file: string;
  line: number;
}

export interface Listing {
  source: Source;
  root: string;
  rev: Revision;
  offered: ListedSkill[];
  select: (typed: string[]) => Selected | Refusal;
  missing: (batch: BatchSkill[], alreadyHere: (name: string) => boolean) => Dependency[];
  // The selectors to type, one list for each `nik add` it takes.
  commands: (skills: ListedSkill[]) => string[][];
}

interface Opened {
  source: Source;
  root: string;
  rev: Revision;
}

const pathInRoot = (root: string, path: string): string =>
  root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;

export const sharedNames = (skills: DiscoveredSkill[]): Set<string> =>
  new Set(
    [...Map.groupBy(skills, (skill) => skill.name)]
      .filter(([, group]) => group.length > 1)
      .map(([name]) => name),
  );

const shadowedIn = (skills: DiscoveredSkill[], root: string): Set<string> => {
  const inLayout = (layout: Bun.Glob, skill: DiscoveredSkill): boolean =>
    layout.match(`${pathInRoot(root, skill.path)}/SKILL.md`);
  const conventional = new Set(
    skills.filter((skill) => inLayout(CONVENTIONAL_LAYOUT, skill)).map((skill) => skill.name),
  );
  return new Set(
    skills
      .filter((skill) => inLayout(PLUGIN_LAYOUT, skill) && conventional.has(skill.name))
      .map((skill) => skill.path),
  );
};

export const sameNameRefusal = (skills: ListedSkill[]): Refusal | undefined => {
  const [name] = sharedNames(skills);
  if (name === undefined) return undefined;
  const paths = skills.filter((skill) => skill.name === name).map((skill) => skill.path);
  return { kind: "same-name", name, paths };
};

// The first mention is cited, but a later Markdown link still settles which skill a shared name means.
export const mergeDependencies = (dependencies: Dependency[]): Dependency[] => {
  const merged = new Map<string, Dependency>();
  for (const dependency of dependencies) {
    const first = merged.get(dependency.key);
    if (first === undefined) merged.set(dependency.key, dependency);
    else if (first.skills.length > 1 && dependency.skills.length === 1) {
      merged.set(dependency.key, { ...first, skills: dependency.skills });
    }
  }
  return [...merged.values()];
};

interface Index<T> {
  byPath: Map<string, T>;
  // Without the shadowed skills, which no name selects.
  byName: Map<string, T[]>;
}

const indexOf = <T extends DiscoveredSkill>(skills: T[], shadowed: Set<string>): Index<T> => {
  const paths = skills.map((skill) => [skill.path, skill] as const);
  const named = paths.filter(([path]) => !shadowed.has(path)).map(([, skill]) => skill);
  return { byPath: new Map(paths), byName: Map.groupBy(named, (skill) => skill.name) };
};

// The order of docs/commands.md: a path in the discovery root, a path in the source, then a name.
const typedSkill = <T extends DiscoveredSkill>(
  { byPath, byName }: Index<T>,
  root: string,
  typed: string,
): T | undefined => {
  const path = typed.replace(/\/+$/u, "");
  const found = byPath.get(join(root, path)) ?? byPath.get(path);
  if (found !== undefined) return found;
  const named = byName.get(basename(typed));
  return named?.length === 1 ? named[0] : undefined;
};

const refuseUnknown = (typed: string[], offered: ListedSkill[]): Refusal => {
  const shared = sharedNames(offered);
  const names = [...new Set(typed.map((given) => basename(given)))].filter((name) =>
    shared.has(name),
  );
  if (names.length > 0) {
    const matches = offered.filter((skill) => names.includes(skill.name));
    return { kind: "shared", names, selectors: matches.map((skill) => skill.selector) };
  }
  const selectors = offered.map((skill) => skill.selector);
  const guesses = typed.flatMap((given) => nearest(given, selectors) ?? []);
  return { kind: "unknown", typed, guesses: [...new Set(guesses)], selectors };
};

const listingOf = (opened: Opened, skills: ListedSkill[], shadowed: Set<string>): Listing => {
  const isShadowed = (skill: ListedSkill): boolean => shadowed.has(skill.path);
  const offered = skills.filter((skill) => !isShadowed(skill));
  const index = indexOf(skills, shadowed);
  const bySelector = new Map(skills.map((skill) => [skill.selector, skill]));

  const meantBy = (name: string, path: string | undefined): ListedSkill[] => {
    if (path === undefined) return index.byName.get(name) ?? [];
    const linked = index.byPath.get(path);
    return linked === undefined ? [] : [linked];
  };

  const select = (typed: string[]): Selected | Refusal => {
    const found = typed.map(
      (given) => typedSkill(index, opened.root, given) ?? bySelector.get(given),
    );
    const selected = [...new Set(found.filter((skill) => skill !== undefined))];
    const copies = selected.filter(isShadowed);
    const [copy] = copies;
    if (copy !== undefined) {
      if (found.some((skill) => skill !== copy)) {
        return { kind: "alone", paths: copies.map((skill) => skill.path) };
      }
      const alone = listingOf({ ...opened, root: copy.path }, [copy], new Set());
      return { kind: "selected", listing: alone, skills: [copy] };
    }
    const unknown = typed.filter((_, at) => found[at] === undefined);
    if (unknown.length > 0) return refuseUnknown(unknown, offered);
    return sameNameRefusal(selected) ?? { kind: "selected", listing, skills: selected };
  };

  const missing = (batch: BatchSkill[], alreadyHere: (name: string) => boolean): Dependency[] => {
    const inBatch = new Set(batch.map((skill) => skill.name));
    const mentioned = batch.flatMap((skill) =>
      findMentions(skill.files, skill, skills)
        .filter(({ name }) => !inBatch.has(name) && !alreadyHere(name))
        .map(({ name, path, file, line }): Dependency => {
          const key = path !== undefined && shadowed.has(path) ? path : name;
          return { key, name, skills: meantBy(name, path), from: skill.name, file, line };
        }),
    );
    return mergeDependencies(mentioned);
  };

  const commands = (wanted: ListedSkill[]): string[][] => {
    const repeated = sharedNames(wanted.filter((skill) => !isShadowed(skill)));
    const needsOwn = (skill: ListedSkill): boolean => isShadowed(skill) || repeated.has(skill.name);
    const together = wanted.filter((skill) => !needsOwn(skill));
    const apart = wanted.filter(needsOwn);
    return [together, ...apart.map((skill) => [skill])]
      .filter((group) => group.length > 0)
      .map((group) => group.map((skill) => skill.selector));
  };

  const listing: Listing = { ...opened, offered, select, missing, commands };
  return listing;
};

const listDiscovered = (opened: Opened, discovered: DiscoveredSkill[]): Listing => {
  const { root } = opened;
  const shadowed = shadowedIn(discovered, root);
  const index = indexOf(discovered, shadowed);
  const skills = discovered.map((skill): ListedSkill => {
    const byName = typedSkill(index, root, skill.name) === skill;
    return { ...skill, selector: byName ? skill.name : pathInRoot(root, skill.path) };
  });
  return listingOf(opened, skills, shadowed);
};

export const openRevision = async (source: Source, rev: Revision, root = ""): Promise<Listing> =>
  listDiscovered({ source, rev, root }, await source.discover(rev.commit, root));

const holdsSkillAt = (skills: DiscoveredSkill[], path: string): boolean =>
  skills.some((skill) => skill.path === path);

interface Found {
  root: string;
  skills: DiscoveredSkill[];
}

// A named path that discovery misses becomes the discovery root when it holds a skill.
const discoverNamed = async (
  source: Source,
  commit: string | undefined,
  dir: string,
  named: string | undefined,
): Promise<Found> => {
  const skills = await source.discover(commit, dir);
  if (named === undefined || holdsSkillAt(skills, named)) return { root: dir, skills };
  const rooted = await source.discover(commit, named);
  return holdsSkillAt(rooted, named) ? { root: named, skills: rooted } : { root: dir, skills };
};

const pathFrom = (anchor: string, path: string): string => [anchor, path].filter(Boolean).join("/");

const skillsFrom = (anchor: string, skills: DiscoveredSkill[]): DiscoveredSkill[] =>
  skills.map((skill) => ({ ...skill, path: pathFrom(anchor, skill.path) }));

export interface OpenedCoordinate {
  listing: Listing;
  // The ref that the coordinate names, after @ or in a forge URL.
  ref: string | undefined;
}

export const openCoordinate = async (
  source: Source,
  coordinate: Coordinate,
  scope: Scope,
): Promise<OpenedCoordinate> => {
  const { skill: named, tree, refNamespace } = coordinate;
  const split = tree ? await source.splitTree(tree, refNamespace) : { dir: "" };
  const ref = coordinate.ref ?? split.ref;
  const rev = await source.resolve(ref);
  const found = await discoverNamed(source, rev.commit, split.dir, named);
  const anchored = source.forScope(scope);
  const listing = listDiscovered(
    { source: anchored.source, rev, root: pathFrom(anchored.root, found.root) },
    skillsFrom(anchored.root, found.skills),
  );
  return { listing, ref };
};

// `npx skills` reads the name after @ as a skill, so a ref that names nothing can be one.
export const skillNamedAsRef = async (
  source: Source,
  coordinate: Coordinate,
  scope: Scope,
): Promise<ListedSkill | undefined> => {
  const { ref, ...unpinned } = coordinate;
  if (ref === undefined || coordinate.skill !== undefined) return undefined;
  const { listing } = await openCoordinate(source, unpinned, scope);
  const named = listing.offered.filter((skill) => skill.name === ref);
  return named.length === 1 ? named[0] : undefined;
};
