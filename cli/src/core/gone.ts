import { join, relative } from "node:path";
import { addFlags } from "./add-command.ts";
import { placementOf } from "./install/lockfile.ts";
import type { InstalledSkill } from "./install/destination.ts";
import type { Scope } from "./paths.ts";
import { nikCommand, shellWord } from "./shell-word.ts";
import { parseCoordinate } from "./source/coordinate.ts";
import { coordinateFor, LOCAL_PREFIX } from "./source/index.ts";
import type { GoneVerdict } from "./source/upstream.ts";

export interface Replacement {
  path: string;
  // The command that adds this skill where the gone one is, once that one is removed.
  add: string;
}

export interface GoneSkill {
  name: string;
  path: string;
  remove: string;
  replacements: Replacement[];
}

// Removal deletes files, so its command names the scope even where scopeFlag leaves it out.
export const removeCommand = (name: string, scope: Scope): string =>
  nikCommand("remove", [name], [scope === "global" ? "-g" : "-p"]);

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

export const goneSkill = ({ skill, namesakes }: GoneVerdict, scope: Scope): GoneSkill => {
  const { name, path } = skill;
  const coordinate = coordinateOf(skill, namesakes.ref);
  const placement = placementOf(skill);
  const flags = addFlags({
    scope,
    copy: placement.kind !== "link",
    ...(placement.kind === "path-copy"
      ? { copyPath: placement.copyPath }
      : { agents: placement.agents }),
  });
  // Shown text escapes a control character, so a command that holds one can't be pasted.
  const replacements = (coordinate === undefined ? [] : namesakes.paths)
    .map((at): Replacement => {
      const typed = pathToType(skill, at);
      return {
        path: at,
        add: nikCommand(`add ${shellWord(coordinate!)}`, typed ? [typed] : [], [flags]),
      };
    })
    .filter(({ add }) => !/\p{Cc}/u.test(add));
  return { name, path, remove: removeCommand(name, scope), replacements };
};
