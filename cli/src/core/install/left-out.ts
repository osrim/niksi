import { isAbsolute, relative } from "node:path";
import { AGENT_IDS, defaultAgents, type AgentId, type DetectedAgent } from "./agents.ts";
import type { InstalledSkill } from "./destination.ts";
import { occupiedAgents } from "./link.ts";
import { placementOf } from "./lockfile.ts";
import type { Scope } from "../paths.ts";
import { nikCommand, shellWord } from "../shell-word.ts";
import { parseCoordinate } from "../source/coordinate.ts";
import { discoveryCoordinate, LOCAL_PREFIX } from "../source/index.ts";

export interface LeftOutGroup {
  names: string[];
  command: string;
}

const recordedAgents = (skill: InstalledSkill): AgentId[] => {
  const placement = placementOf(skill);
  return placement.kind === "path-copy" ? [] : placement.agents;
};

// A person can also have the skill from elsewhere: an unmanaged directory, or the global scope.
const reaches = (skill: InstalledSkill, scope: Scope, inUse: DetectedAgent[]): boolean => {
  const held = [
    ...recordedAgents(skill),
    ...occupiedAgents(skill.name, scope),
    ...occupiedAgents(skill.name, "global"),
  ];
  return inUse.some((agent) => agent.reads.some((id) => held.includes(id)));
};

const localCoordinate = (dir: string): string => {
  const fromHere = relative(process.cwd(), dir);
  const outside = isAbsolute(fromHere) || fromHere.startsWith("..");
  // The final slash keeps an @ in the last directory name from reading as a ref.
  return `${outside ? dir : `./${fromHere}`}/`.replace(/\/+$/u, "/");
};

const reopens = (coordinate: string, { source }: InstalledSkill): boolean => {
  try {
    const { kind, repo } = parseCoordinate(coordinate);
    return kind === "local" || repo === source;
  } catch {
    return false;
  }
};

// Opens the source at the recorded commit, so `add` finds the recorded content and extends the
// entry. At the newest revision, it would update the skill too.
const recordedCoordinate = ({ source, root, commit }: InstalledSkill): string | undefined => {
  const discovery = discoveryCoordinate({
    source,
    ...(root === undefined ? {} : { root }),
    ...(commit === undefined ? {} : { commit }),
  });
  if (source.startsWith(LOCAL_PREFIX)) {
    return discovery === undefined ? undefined : localCoordinate(discovery);
  }
  if (commit === undefined) return undefined;
  return discovery === undefined || discovery === source ? `${source}@${commit}` : discovery;
};

// A path selects one skill even when its source holds two of that name.
const selectorOf = ({ name, path, root = "" }: InstalledSkill): string => {
  if (path === root) return name;
  return root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
};

export const leftOutSkills = (
  skills: InstalledSkill[],
  scope: Scope,
  inUse: DetectedAgent[],
  chosen: AgentId[] = AGENT_IDS,
): LeftOutGroup[] => {
  if (inUse.length === 0) return [];
  const wanted = defaultAgents(
    scope,
    inUse.map((agent) => ({ ...agent, reads: agent.reads.filter((id) => chosen.includes(id)) })),
  );
  const addable = skills.flatMap((skill) => {
    const recorded = recordedAgents(skill);
    if (recorded.length === 0 || reaches(skill, scope, inUse)) return [];
    const coordinate = recordedCoordinate(skill);
    if (coordinate === undefined || !reopens(coordinate, skill)) return [];
    const agents = AGENT_IDS.filter((id) => recorded.includes(id) || wanted.includes(id));
    const flags = [
      scope === "global" ? "-g" : "-p",
      `--agent ${agents.join(",")}`,
      skill.copy ? "--copy" : "",
    ];
    return [{ skill, coordinate, flags, key: [coordinate, skill.root, ...flags].join("\n") }];
  });
  return [...Map.groupBy(addable, ({ key }) => key).values()].map((group) => ({
    names: group.map(({ skill }) => skill.name),
    command: nikCommand(
      `add ${shellWord(group[0]!.coordinate)}`,
      group.map(({ skill }) => selectorOf(skill)),
      group[0]!.flags,
    ),
  }));
};
