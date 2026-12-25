import { lstat, readdir, readlink, stat } from "node:fs/promises";
import { basename, dirname, join, parse, relative, resolve, sep } from "node:path";
import type { Scope } from "../paths.ts";
import { isSkillContent, readDirFiles, type SkillFile } from "../skill/files.ts";
import { holdsOnly, integrityOf } from "../skill/integrity.ts";
import {
  installedSkills,
  localSourcePath,
  recordedPaths,
  type InstalledSkill,
} from "./destination.ts";
import { SKILLS_DIRS, skillsDir } from "./agents.ts";
import { linkedAgents, skillPath } from "./link.ts";
import { emptyLock, placementOf, readLock } from "./lockfile.ts";
import { otherScope } from "./scope.ts";
import { realpathOrNearest, relativeInside } from "./target.ts";

export interface Holder {
  name: string;
  scope: Scope;
}

export interface Outcome {
  // `keep` drops only the entry. `refuse` is for a purge that would take the files of a skill that
  // it does not name.
  kind: "delete" | "keep" | "refuse";
  folders: string[];
  // Nothing can restore the skill once its folders are gone.
  onlyCopy: boolean;
  neededBy: Holder[];
}

// The identities of a path and of every directory above it. They compare right on a disk that
// ignores case, where two spellings are one folder.
type Lineage = string[];

interface Need {
  path: string;
  lineage: Lineage;
  // Whether everything below the path is needed too.
  whole: boolean;
  // Whether it is the folder of a skill, or of its source.
  isSkill: boolean;
}

interface Surveyed {
  skill: InstalledSkill;
  holder: Holder;
  // False for a folder of the user, which can have the name of a selected skill.
  tracked: boolean;
  // Real directories, as recorded.
  folders: string[];
  // What deleting the skill takes away: its folders, and links to them.
  doomed: Lineage[];
  files: Need[];
  source: Need[];
}

const MAX_LINKS = 40;

const identify = async (path: string): Promise<string | undefined> => {
  const stats = await lstat(path, { bigint: true }).catch(() => undefined);
  return stats && `${stats.dev}:${stats.ino}`;
};

// `path` has no link in the directories above it.
const lineageOf = async (path: string): Promise<Lineage> => {
  const lineage: Lineage = [];
  for (let current = path; ; current = dirname(current)) {
    const id = await identify(current);
    if (id !== undefined) lineage.push(id);
    if (current === dirname(current)) return lineage;
  }
};

const located = async (path: string): Promise<string> =>
  join(await realpathOrNearest(dirname(path)), basename(path));

// Every link that the way to `path` goes through, then where it ends. Undefined when it ends
// nowhere. `realpath` gives only the end, and a deleted link breaks the way too.
const trailOf = async (path: string): Promise<{ links: string[]; end: string } | undefined> => {
  const links: string[] = [];
  let current = parse(resolve(path)).root;
  let rest = relative(current, resolve(path)).split(sep).filter(Boolean);
  while (rest.length > 0) {
    const [segment, ...after] = rest;
    const next = join(current, segment!);
    const stats = await lstat(next).catch(() => undefined);
    if (stats === undefined || links.length > MAX_LINKS) return undefined;
    rest = after;
    if (!stats.isSymbolicLink()) {
      current = next;
      continue;
    }
    links.push(next);
    const target = await readlink(next);
    if (target.startsWith(sep)) current = parse(target).root;
    rest = [...target.split(sep).filter((part) => part !== "" && part !== "."), ...after];
  }
  return { links, end: current };
};

const point = async (path: string): Promise<Need> => ({
  path,
  lineage: await lineageOf(path),
  whole: false,
  isSkill: false,
});

// What the skill at `root` reads: the way to it, and the way to every file it links to, also in a
// linked directory. A folder of another skill inside it is that skill's own.
const needsOf = async (root: string, ofSkills: ReadonlySet<string>): Promise<Need[]> => {
  const start = await trailOf(root);
  if (start === undefined) return [];
  const needs = await Promise.all(start.links.map(point));
  needs.push({ ...(await point(start.end)), isSkill: true });
  const above = await lineageOf(start.end);
  const seen = new Set<string>();
  const follow = async (link: string): Promise<void> => {
    const trail = await trailOf(link);
    if (trail === undefined) return;
    needs.push(...(await Promise.all(trail.links.map(point))));
    const end = await point(trail.end);
    const { lineage } = end;
    const isDirectory = (await lstat(trail.end)).isDirectory();
    // A link up to a directory around the skill, such as the project, names no other skill.
    const isAround = above.includes(lineage[0]!);
    needs.push({ ...end, whole: isDirectory && !isAround });
    if (isDirectory && !isAround && !ofSkills.has(lineage[0]!)) await walk(trail.end);
  };
  const walk = async (dir: string): Promise<void> => {
    const id = await identify(dir);
    if (id === undefined || seen.has(id)) return;
    seen.add(id);
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const path = join(dir, entry.name);
      if (!isSkillContent(entry.name) || ofSkills.has((await identify(path)) ?? "")) continue;
      if (entry.isDirectory()) await walk(path);
      else await follow(path);
    }
  };
  await walk(start.end);
  return needs;
};

const takes = (doomed: Lineage[], need: Need): boolean =>
  doomed.some(
    (gone) => need.lineage.includes(gone[0]!) || (need.whole && gone.includes(need.lineage[0]!)),
  );

// The places a skill is read from: its folders, and the links of its agents to them.
const recordedPlaces = async (skill: InstalledSkill, scope: Scope): Promise<string[]> => {
  if (skill.disabled === true) return [];
  const places = await recordedPaths(skill, scope);
  if (placementOf(skill).kind === "link") {
    for (const agent of await linkedAgents(skill.name, scope)) {
      places.push(skillPath(skill.name, scope, agent));
    }
  }
  return places;
};

const realFolders = async (places: string[]): Promise<string[]> => {
  const folders = new Map<string, string>();
  for (const place of places) {
    if (!(await lstat(place)).isDirectory()) continue;
    const id = (await identify(place))!;
    if (!folders.has(id)) folders.set(id, place);
  }
  return [...folders.values()];
};

interface Subject {
  skill: InstalledSkill;
  scope: Scope;
  places?: string[] | undefined;
}

interface Placed extends Subject {
  places: string[];
  doomed: Lineage[];
}

const placed = async ({ skill, scope, places: given }: Subject): Promise<Placed> => {
  const recorded = given ?? (await recordedPlaces(skill, scope).catch(() => []));
  const taken = await Promise.all(recorded.map(identify));
  const places = recorded.filter((_, index) => taken[index] !== undefined);
  const doomed = await Promise.all(places.map(async (place) => lineageOf(await located(place))));
  return { skill, scope, places, doomed };
};

const idsOf = (skills: Placed[]): Set<string> =>
  new Set(skills.flatMap(({ doomed }) => doomed.map((lineage) => lineage[0]!)));

const hasSkillFile = async (dir: string): Promise<boolean> =>
  (await stat(join(dir, "SKILL.md")).catch(() => undefined))?.isFile() === true;

// Skill folders of the user in an agent's directory, such as one that `remove` kept earlier.
const untrackedSkills = async (tracked: ReadonlySet<string>): Promise<Subject[]> => {
  const found = new Map<string, Subject>();
  for (const scope of ["project", "global"] as const) {
    for (const { id: agent } of SKILLS_DIRS) {
      const dir = skillsDir(scope, agent);
      for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        const place = join(dir, entry.name);
        const id = (await identify(place)) ?? "";
        if (tracked.has(id) || found.has(id) || !(await hasSkillFile(place))) continue;
        const skill = { name: entry.name, source: "", path: "", integrity: "" };
        found.set(id, { skill: { ...skill, track: "auto" }, scope, places: [place] });
      }
    }
  }
  return [...found.values()];
};

const surveyAll = async (subjects: Subject[]): Promise<Surveyed[]> => {
  const tracked = await Promise.all(subjects.map(placed));
  const found = await untrackedSkills(idsOf(tracked));
  const untracked = found.map(({ skill }) => skill);
  const all = [...tracked, ...(await Promise.all(found.map(placed)))];
  const ofSkills = idsOf(all);
  const surveyed: Surveyed[] = [];
  for (const { skill, scope, places, doomed } of all) {
    const source = localSourcePath(skill);
    surveyed.push({
      skill,
      holder: { name: skill.name, scope },
      tracked: !untracked.includes(skill),
      folders: await realFolders(places),
      doomed,
      files: (await Promise.all(places.map((place) => needsOf(place, ofSkills)))).flat(),
      source: source === undefined ? [] : await needsOf(source, ofSkills),
    });
  }
  return surveyed;
};

const isOnlyCopy = async ({ skill, folders, doomed, source }: Surveyed): Promise<boolean> => {
  const path = localSourcePath(skill);
  if (path === undefined || folders.length === 0) return false;
  return !(await hasSkillFile(path)) || source.some((need) => takes(doomed, need));
};

// Every skill of both lockfiles.
const subjectsOf = async (
  skills: InstalledSkill[],
  scope: Scope,
  placesOf?: ReadonlyMap<string, string[]>,
): Promise<Subject[]> => {
  const other = otherScope(scope);
  const others = installedSkills(await readLock(other).catch(emptyLock));
  return [
    ...skills.map((skill) => ({ skill, scope, places: placesOf?.get(skill.name) })),
    ...others.map((skill) => ({ skill, scope: other })),
  ];
};

interface Removal {
  // Every skill of the scope's lockfile.
  skills: InstalledSkill[];
  scope: Scope;
  selected: string[];
  // Selected skills whose files the user chose to delete, and to keep.
  purged?: string[];
  spared?: string[];
  // Where a skill is on disk, for one that the lockfile no longer describes.
  placesOf?: ReadonlyMap<string, string[]>;
}

// Decides for the whole run before anything is deleted, because folders of skills can lie in each
// other. The files of a skill that stays must survive, and so must every local source: it is why
// the copy of a deleted skill may go. A folder that holds one of them stays, which can hold back
// the next folder, until nothing changes. So the order of the names has no effect.
export const planRemoval = async ({
  skills,
  scope,
  selected,
  purged = [],
  spared = [],
  placesOf,
}: Removal): Promise<Map<string, Outcome>> => {
  const surveyed = await surveyAll(await subjectsOf(skills, scope, placesOf));
  const plan = new Map<string, Outcome>();
  const isSelected = ({ holder, tracked }: Surveyed): boolean =>
    tracked && holder.scope === scope && selected.includes(holder.name);
  for (const one of surveyed) {
    const { name } = one.holder;
    if (!isSelected(one)) continue;
    const onlyCopy = await isOnlyCopy(one);
    const keep = spared.includes(name) || (onlyCopy && !purged.includes(name));
    const { folders } = one;
    plan.set(name, { kind: keep ? "keep" : "delete", folders, onlyCopy, neededBy: [] });
  }

  const outcomeOf = (one: Surveyed): Outcome | undefined =>
    isSelected(one) ? plan.get(one.holder.name) : undefined;
  const surviving = async (one: Surveyed): Promise<Need[]> => {
    const kind = outcomeOf(one)?.kind;
    if (kind === "delete") return purged.includes(one.holder.name) ? [] : one.source;
    if (kind !== "keep") return [...one.files, ...one.source];
    const kept = await Promise.all(
      one.folders.map(async (folder) => ({ ...(await point(await located(folder))), whole: true })),
    );
    return [...one.files, ...one.source, ...kept];
  };

  for (;;) {
    const survivors = await Promise.all(
      surveyed.map(async (one) => ({ one, needs: await surviving(one) })),
    );
    const blocked = surveyed.flatMap((one) => {
      if (outcomeOf(one)?.kind !== "delete") return [];
      const neededBy = survivors
        .filter(({ one: holder }) => holder !== one)
        .filter(({ needs }) => needs.some((need) => takes(one.doomed, need)))
        .map(({ one: survivor }) => survivor.holder);
      return neededBy.length > 0 ? [{ name: one.holder.name, neededBy }] : [];
    });
    if (blocked.length === 0) return plan;
    for (const { name, neededBy } of blocked) {
      const kind = purged.includes(name) ? "refuse" : "keep";
      plan.set(name, { ...plan.get(name)!, kind, neededBy });
    }
  }
};

const isDropped = async (need: Need, folder: string, next: SkillFile[]): Promise<boolean> => {
  const inside = relativeInside(await located(need.path), await realpathOrNearest(folder));
  if (inside === undefined || inside === ".") return false;
  const kept = new Set(next.map(({ path }) => path));
  if (!(await lstat(need.path)).isDirectory()) return !kept.has(inside);
  const prefix = `${inside}/`;
  if (!need.isSkill) {
    return (await readDirFiles(need.path)).some(({ path }) => !kept.has(prefix + path));
  }
  const files = next
    .filter(({ path }) => path.startsWith(prefix))
    .map(({ path, content, mode }) => ({ path: path.slice(prefix.length), content, mode }));
  return !(await holdsOnly(need.path, integrityOf(files)));
};

interface Replacement {
  // Every skill of the scope's lockfile.
  skills: InstalledSkill[];
  scope: Scope;
  name: string;
  folder: string;
  next: SkillFile[];
}

// The other skills that lose a file when `next` replaces what is in the folder of a skill. A file
// that a skill only links to may change, as it does with each update, but it must not go.
export const losersOf = async ({
  skills,
  scope,
  name,
  folder,
  next,
}: Replacement): Promise<Holder[]> => {
  const paths = new Set(next.map(({ path }) => path));
  const present = await readDirFiles(folder);
  const isPlain = present.every(({ path }) => paths.has(path) && !path.endsWith("/SKILL.md"));
  if (isPlain) return [];
  const losers: Holder[] = [];
  for (const { holder, tracked, files, source } of await surveyAll(
    await subjectsOf(skills, scope),
  )) {
    if (tracked && holder.name === name && holder.scope === scope) continue;
    const lost = await Promise.all(
      [...files, ...source].map((need) => isDropped(need, folder, next)),
    );
    if (lost.includes(true)) losers.push(holder);
  }
  return losers;
};
