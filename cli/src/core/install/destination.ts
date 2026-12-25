import { AGENT_IDS, defaultAgents, type AgentId } from "./agents.ts";
import type { Destination } from "./apply.ts";
import {
  canonicalPath,
  copyState,
  dirModified,
  linkedAgents,
  linkReachesCanonical,
  occupiedAgents,
  refusePresent,
  removeCanonical,
  removeCopy,
  resolvedAgents,
  skillPath,
  unlinkSkill,
} from "./link.ts";
import { directoryState, forgetSkill, recordOf } from "./install-record.ts";
import { placementOf, type LockEntry, type Lockfile } from "./lockfile.ts";
import type { Scope } from "../paths.ts";
import { pathCopyDisplay, pathCopyState, pathCopyTarget, removePathCopy } from "./path-copy.ts";
import { isInside, realpathOrNearest } from "./target.ts";
import { integrityOfDir } from "../skill/integrity.ts";
import { coordinateFor, LOCAL_PREFIX } from "../source/index.ts";
import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";

export type InstalledSkill = LockEntry & { name: string };

export const installedSkills = (lock: Lockfile): InstalledSkill[] =>
  Object.entries(lock.skills).map(([name, entry]) => Object.assign({ name }, entry));

export type Location =
  | { kind: "link" | "agent-copy"; agents: AgentId[]; occupied: AgentId[] }
  | { kind: "path-copy"; copyPath: string; present: boolean };

export const locationAgents = (location: Location): AgentId[] =>
  location.kind === "path-copy" ? [] : location.agents;

// Includes dangling or retargeted links, which hold no working copy but still need removing.
export const occupiedLocationAgents = (location: Location): AgentId[] =>
  location.kind === "path-copy" ? [] : location.occupied;

export const locationPresent = (location: Location): boolean =>
  location.kind === "path-copy" ? location.present : location.agents.length > 0;

export const locationDisplayPath = (name: string, location: Location): string =>
  location.kind === "path-copy"
    ? pathCopyDisplay(name, location.copyPath)
    : location.agents.join(", ");

const presentAgents = (name: string, scope: Scope, recorded: AgentId[]): AgentId[] =>
  resolvedAgents(name, scope).filter((agent) => recorded.includes(agent));

type DestinationResult = { destination: Destination; defaulted: boolean };

// Disabling a skill releases its disk location, so whatever sits there now is not its own.
const releasedLocation = (skill: InstalledSkill): Location => {
  const placement = placementOf(skill);
  return placement.kind === "path-copy"
    ? { kind: "path-copy", copyPath: placement.copyPath, present: false }
    : { kind: placement.kind, agents: [], occupied: [] };
};

export const locationOf = async (skill: InstalledSkill, scope: Scope): Promise<Location> => {
  if (skill.disabled === true) return releasedLocation(skill);
  const placement = placementOf(skill);
  if (placement.kind === "link") {
    const occupied = await linkedAgents(skill.name, scope);
    const reached = await Promise.all(
      occupied.map((agent) => linkReachesCanonical(skill.name, scope, agent)),
    );
    return { kind: "link", agents: occupied.filter((_, i) => reached[i]), occupied };
  }
  if (placement.kind === "agent-copy") {
    return {
      kind: "agent-copy",
      agents: presentAgents(skill.name, scope, placement.agents),
      occupied: occupiedAgents(skill.name, scope).filter((agent) =>
        placement.agents.includes(agent),
      ),
    };
  }
  const { copyPath } = placement;
  return {
    kind: "path-copy",
    copyPath,
    present: existsSync(await pathCopyTarget(skill.name, copyPath)),
  };
};

export const locationsOf = async (
  skills: InstalledSkill[],
  scope: Scope,
): Promise<Map<string, Location>> =>
  new Map(
    await Promise.all(
      skills.map(async (skill): Promise<[string, Location]> => [
        skill.name,
        await locationOf(skill, scope),
      ]),
    ),
  );

export interface Shortfall {
  agents: AgentId[];
  restore: boolean;
}

export const shortfallOf = async (
  skill: InstalledSkill,
  scope: Scope,
  chosen: AgentId[],
): Promise<Shortfall> => {
  const location = await locationOf(skill, scope);
  const agents = locationAgents(location);
  return {
    agents: chosen.filter((agent) => !agents.includes(agent)),
    restore: location.kind === "path-copy" && !location.present,
  };
};

export const shortfallEmpty = ({ agents, restore }: Shortfall): boolean =>
  agents.length === 0 && !restore;

export const lackingAgents = async (
  skill: InstalledSkill,
  scope: Scope,
  chosen: AgentId[],
): Promise<AgentId[]> => (await shortfallOf(skill, scope, chosen)).agents;

const differingPaths = async (skill: InstalledSkill, scope: Scope): Promise<string[]> => {
  if (skill.disabled === true) return [];
  const paths: string[] = [];
  for (const path of await recordedPaths(skill, scope)) {
    if (existsSync(path) && (await integrityOfDir(path)) !== skill.integrity) paths.push(path);
  }
  return paths;
};

const namesWhere = async (
  skills: InstalledSkill[],
  test: (skill: InstalledSkill) => Promise<boolean>,
): Promise<Set<string>> => {
  const hits = await Promise.all(skills.map(test));
  return new Set(skills.filter((_, index) => hits[index]).map(({ name }) => name));
};

export const modifiedSkills = (skills: InstalledSkill[], scope: Scope): Promise<Set<string>> =>
  namesWhere(skills, async (skill) => (await differingPaths(skill, scope)).length > 0);

// Modified skills with a directory that niksi can't prove it wrote as it is, so replacing it can
// lose edits.
export const editedSkills = (skills: InstalledSkill[], scope: Scope): Promise<Set<string>> =>
  namesWhere(skills, async (skill) => {
    const recorded = await recordOf(scope, skill.name);
    for (const path of await differingPaths(skill, scope)) {
      if ((await directoryState(scope, recorded, path)) !== "unchanged") return true;
    }
    return false;
  });

// True when every place `install` would write already holds the recorded content.
export const skillInPlace = async (
  skill: InstalledSkill,
  scope: Scope,
  chosen: AgentId[],
): Promise<boolean> => {
  const placement = placementOf(skill);
  if (placement.kind === "link") {
    const canonical = canonicalPath(skill.name, scope);
    if (!existsSync(canonical) || (await dirModified(canonical, skill.integrity))) return false;
    const agents = placement.agents.length > 0 ? placement.agents : chosen;
    const reached = await Promise.all(
      agents.map((agent) => linkReachesCanonical(skill.name, scope, agent)),
    );
    return reached.every(Boolean);
  }
  if (placement.kind === "agent-copy") {
    const state = await copyState(skill.name, skill.integrity, scope, placement.agents);
    return state.missing.length === 0 && state.modified.length === 0;
  }
  const state = await pathCopyState(skill.name, skill.integrity, placement.copyPath);
  return !state.missing && !state.modified;
};

export const installedPath = async (skill: InstalledSkill, scope: Scope): Promise<string> => {
  const placement = placementOf(skill);
  if (placement.kind === "link") return canonicalPath(skill.name, scope);
  if (placement.kind === "agent-copy") {
    const [present] = presentAgents(skill.name, scope, placement.agents);
    return skillPath(skill.name, scope, present ?? placement.agents[0]!);
  }
  return await pathCopyTarget(skill.name, placement.copyPath);
};

// Every present copy, since agent copies can drift apart and each one is loaded.
export const installedPaths = async (skill: InstalledSkill, scope: Scope): Promise<string[]> => {
  const placement = placementOf(skill);
  if (placement.kind !== "agent-copy") return [await installedPath(skill, scope)];
  return presentAgents(skill.name, scope, placement.agents).map((agent) =>
    skillPath(skill.name, scope, agent),
  );
};

// Every directory a skill's placement writes. A link's one directory is its canonical copy.
export const recordedPaths = async (skill: InstalledSkill, scope: Scope): Promise<string[]> => {
  const placement = placementOf(skill);
  if (placement.kind === "link") return [canonicalPath(skill.name, scope)];
  if (placement.kind === "path-copy") return [await pathCopyTarget(skill.name, placement.copyPath)];
  return placement.agents.map((agent) => skillPath(skill.name, scope, agent));
};

export const localSourceDir = async (skill: InstalledSkill): Promise<string | undefined> =>
  skill.source.startsWith(LOCAL_PREFIX)
    ? await realpathOrNearest(join(coordinateFor(skill.source), skill.path))
    : undefined;

// `nik adopt` records a skill with no known source as its own source. Deleting it deletes both.
export const holdsOwnSource = async (skill: InstalledSkill, scope: Scope): Promise<boolean> => {
  const source = await localSourceDir(skill);
  if (source === undefined) return false;
  const paths = await Promise.all((await recordedPaths(skill, scope)).map(realpathOrNearest));
  return paths.includes(source);
};

// The folders to lose when the skill is deleted and nothing can restore it: its local source is in
// one of them, or is gone. Empty when the source is elsewhere. A link holds no files itself.
export const onlyCopies = async (skill: InstalledSkill, scope: Scope): Promise<string[]> => {
  if (skill.disabled === true) return [];
  const source = await localSourceDir(skill);
  if (source === undefined) return [];
  const folders = new Map<string, string>();
  for (const path of await recordedPaths(skill, scope)) {
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) continue;
    const real = await realpathOrNearest(path);
    if (!folders.has(real)) folders.set(real, path);
  }
  const holdsSource = [...folders.keys()].some((folder) => isInside(source, folder));
  if (!holdsSource && existsSync(join(source, "SKILL.md"))) return [];
  return [...folders.values()];
};

export const addDestination = (
  entry: LockEntry | undefined,
  dest: {
    scope: Scope;
    agents: AgentId[];
    lock: Lockfile;
    copy: boolean;
    copyPath?: string | undefined;
    restore?: boolean;
  },
): Destination => {
  const { scope, agents, lock, copyPath } = dest;
  if (copyPath !== undefined) {
    // A copy found missing is restored only if nothing took its place since.
    if (dest.restore === true) {
      return { kind: "path-copy", scope, lock, root: copyPath, managed: false, createOnly: true };
    }
    const managed = entry?.copyPath === copyPath;
    return { kind: "path-copy", scope, lock, root: copyPath, managed };
  }
  const copy = entry ? placementOf(entry).kind === "agent-copy" : dest.copy;
  if (copy) return { kind: "agent-copy", scope, agents, lock, managed: entry?.agents ?? [] };
  const managed =
    entry !== undefined && entry.disabled !== true && placementOf(entry).kind === "link";
  return { kind: "link", scope, agents, lock, managed };
};

export const updateDestination = async (
  skill: InstalledSkill,
  scope: Scope,
  lock: Lockfile,
): Promise<DestinationResult> => {
  const placement = placementOf(skill);
  if (placement.kind === "link") {
    const held = new Set([...placement.agents, ...(await linkedAgents(skill.name, scope))]);
    const agents =
      held.size > 0 ? AGENT_IDS.filter((agent) => held.has(agent)) : defaultAgents(scope);
    return {
      destination: { kind: "link", scope, lock, agents, managed: true },
      defaulted: held.size === 0,
    };
  }
  if (placement.kind === "agent-copy") {
    const agents = placement.agents;
    return {
      destination: { kind: "agent-copy", scope, lock, agents, managed: agents },
      defaulted: false,
    };
  }
  return {
    destination: { kind: "path-copy", scope, lock, root: placement.copyPath, managed: true },
    defaulted: false,
  };
};

export const targetPaths = async (name: string, destination: Destination): Promise<string[]> => {
  if (destination.kind === "path-copy") return [await pathCopyTarget(name, destination.root)];
  const paths = destination.agents.map((agent) => skillPath(name, destination.scope, agent));
  return destination.kind === "link" ? [canonicalPath(name, destination.scope), ...paths] : paths;
};

const releasedTarget = (skill: InstalledSkill, scope: Scope, chosen: AgentId[]): Destination => {
  const placement = placementOf(skill);
  const createOnly = true;
  if (placement.kind === "path-copy") {
    return { kind: "path-copy", scope, createOnly, root: placement.copyPath, managed: false };
  }
  if (placement.kind === "agent-copy") {
    return { kind: "agent-copy", scope, createOnly, agents: placement.agents, managed: [] };
  }
  const agents = placement.agents.length > 0 ? placement.agents : chosen;
  return { kind: "link", scope, createOnly, agents };
};

// A released location may now hold anything, so every path the restore would write must be free.
const releasedDestination = async (
  skill: InstalledSkill,
  scope: Scope,
  chosen: AgentId[],
): Promise<Destination> => {
  const destination = releasedTarget(skill, scope, chosen);
  for (const path of await targetPaths(skill.name, destination)) refusePresent(path);
  return destination;
};

export const installDestination = async (
  skill: InstalledSkill,
  scope: Scope,
  chosen: AgentId[],
): Promise<Destination> => {
  if (skill.disabled === true) return releasedDestination(skill, scope, chosen);
  const placement = placementOf(skill);
  if (placement.kind === "link") {
    const agents = placement.agents.length > 0 ? placement.agents : chosen;
    return { kind: "link", scope, agents, managed: true };
  }
  if (placement.kind === "agent-copy") {
    const state = await copyState(skill.name, skill.integrity, scope, placement.agents);
    return {
      kind: "agent-copy",
      scope,
      agents: [...state.missing, ...state.modified],
      managed: placement.agents,
    };
  }
  return { kind: "path-copy", scope, root: placement.copyPath, managed: true };
};

export const removeInstalledSkill = async (
  name: string,
  scope: Scope,
  location: Location,
): Promise<void> => {
  if (location.kind === "path-copy") {
    await removePathCopy(name, location.copyPath);
  } else if (location.kind === "agent-copy") {
    for (const agent of location.occupied) await removeCopy(name, scope, agent);
  } else {
    for (const agent of location.occupied) await unlinkSkill(name, scope, agent);
    await removeCanonical(name, scope);
  }
  await forgetSkill(scope, name);
};
