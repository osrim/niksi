import { join, relative } from "node:path";
import { addFlags } from "./add-command.ts";
import { placementOf } from "./install/lockfile.ts";
import type { InstalledSkill } from "./install/destination.ts";
import { planRemoval, type Outcome } from "./install/removal-plan.ts";
import type { Scope } from "./paths.ts";
import { nikCommand, shellWord } from "./shell-word.ts";
import { parseCoordinate } from "./source/coordinate.ts";
import { coordinateFor, LOCAL_PREFIX } from "./source/index.ts";
import { namesakeFinder, type FindNamesakes, type Namesakes } from "./source/namesakes.ts";
import type { GoneVerdict, UpdateVerdict } from "./source/upstream.ts";

export interface GoneSkill {
  name: string;
  path: string;
  // The paths of the skills in the source that have its name.
  namesakes: string[];
  // What `remove` does with the installed files: `purge` deletes the only copy of them.
  removal: "delete" | "keep" | "purge";
  remove: string;
  // One command per namesake. Empty when `nik add` could not put it where the gone skill is.
  adds: string[];
}

// Removal deletes files, so its command names the scope even where scopeFlag leaves it out.
export const removeCommand = (name: string, scope: Scope, flags: string[] = []): string =>
  nikCommand("remove", [name], [scope === "global" ? "-g" : "-p", ...flags]);

const GITHUB = /^https:\/\/github\.com\/(?=[^/]+\/[^/]+$)/u;

// A path inside the project stays relative, so the command also works in another checkout.
const localCoordinate = ({ source, root = "" }: InstalledSkill): string => {
  const dir = join(coordinateFor(source), root);
  if (source.startsWith(`${LOCAL_PREFIX}/`)) return dir;
  const path = relative(process.cwd(), dir) || ".";
  return path.startsWith("../") ? path : `./${path}`;
};

// Undefined when `nik add` would not read this source and ref back from the text.
const coordinateOf = (skill: InstalledSkill, ref: string | undefined): string | undefined => {
  const local = skill.source.startsWith(LOCAL_PREFIX);
  const base = local ? localCoordinate(skill) : skill.source.replace(GITHUB, "");
  const text = ref === undefined ? base : `${base}@${ref}`;
  const repo = local ? join(coordinateFor(skill.source), skill.root ?? "") : skill.source;
  try {
    const parsed = parseCoordinate(text);
    const plain = parsed.skill === undefined && parsed.tree === undefined;
    return plain && parsed.repo === repo && parsed.ref === ref ? text : undefined;
  } catch {
    return undefined;
  }
};

const pathToType = ({ source, root }: InstalledSkill, path: string): string =>
  source.startsWith(LOCAL_PREFIX) && root ? path.slice(root.length + 1) : path;

const addCommands = (skill: InstalledSkill, { paths, ref }: Namesakes, scope: Scope): string[] => {
  const coordinate = coordinateOf(skill, ref);
  if (coordinate === undefined) return [];
  const placement = placementOf(skill);
  const flags = addFlags({
    scope,
    copy: placement.kind !== "link",
    ...(placement.kind === "path-copy"
      ? { copyPath: placement.copyPath }
      : { agents: placement.agents }),
  });
  return (
    paths
      .map((path) => pathToType(skill, path))
      .map((typed) =>
        nikCommand(`add ${shellWord(coordinate)}`, typed === "" ? [] : [typed], [flags]),
      )
      // Shown text escapes a control character, so a command that holds one can't be pasted.
      .filter((command) => !/\p{Cc}/u.test(command))
  );
};

const goneSkill = async (
  { skill, source, upstream }: GoneVerdict,
  { skills, scope, findNamesakes }: Context,
): Promise<GoneSkill> => {
  const { name, path } = skill;
  const removalOf = async (purged: string[]): Promise<Outcome> =>
    (await planRemoval({ skills, scope, selected: [name], purged })).get(name)!;
  const namesakes = await findNamesakes(skill, source, upstream);
  const adds = addCommands(skill, namesakes, scope);
  const gone = { name, path, namesakes: namesakes.paths };
  const { kind, onlyCopy } = await removalOf([]);
  if (kind === "delete") {
    return { ...gone, removal: "delete", remove: removeCommand(name, scope), adds };
  }
  // `nik add` refuses to replace a folder that `nik remove` kept.
  if (adds.length > 0 && onlyCopy && (await removalOf([name])).kind === "delete") {
    return { ...gone, removal: "purge", remove: removeCommand(name, scope, ["--purge"]), adds };
  }
  return { ...gone, removal: "keep", remove: removeCommand(name, scope), adds: [] };
};

interface Context {
  // Every skill of the scope's lockfile.
  skills: InstalledSkill[];
  scope: Scope;
  findNamesakes: FindNamesakes;
}

// What to say and to run for each skill that its source no longer has, by name.
export const goneSkills = async (
  verdicts: UpdateVerdict[],
  skills: InstalledSkill[],
  scope: Scope,
): Promise<Map<string, GoneSkill>> => {
  const context = { skills, scope, findNamesakes: namesakeFinder() };
  const gone = verdicts.filter((verdict) => verdict.kind === "gone");
  const described = await Promise.all(gone.map((verdict) => goneSkill(verdict, context)));
  return new Map(described.map((skill) => [skill.name, skill]));
};
