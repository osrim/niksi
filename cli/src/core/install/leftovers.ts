import { lstat } from "node:fs/promises";
import type { Scope } from "../paths.ts";
import { AGENT_IDS, type AgentId } from "./agents.ts";
import { installedSkills } from "./destination.ts";
import {
  forgetSkill,
  placeState,
  readRecord,
  type PlaceState,
  type RecordedSkill,
} from "./install-record.ts";
import { canonicalPath, displayPath, ownLinkAgents, skillPath } from "./link.ts";
import { splitDisabled, type Lockfile, type Placement } from "./lockfile.ts";
import { pathCopyTarget } from "./path-copy.ts";
import { setAside, type Aside } from "./replace.ts";

// A skill niksi wrote in this checkout that the lockfile dropped or disabled since.
export type Leftover = { name: string; disabled: boolean } & (
  | { kind: "removed" }
  // Edited since niksi wrote it, or with a place that niksi has no proof it wrote.
  | { kind: "edited" | "not-created"; paths: string[] }
  | { kind: "failed"; error: unknown }
);

interface Place {
  path: string;
  agent?: AgentId;
}

interface FoundLeftover {
  name: string;
  disabled: boolean;
  recorded: RecordedSkill;
  // Directories first, so links go last.
  places: Place[];
}

const agentPlaces = (name: string, scope: Scope, agents: AgentId[]): Place[] =>
  agents.map((agent) => ({ agent, path: skillPath(name, scope, agent) }));

const pathCopyPlaces = (name: string, copyPath: string): Promise<Place[]> =>
  pathCopyTarget(name, copyPath).then(
    (path) => [{ path }],
    // It now resolves outside the project, so it is out of reach.
    () => [],
  );

const placesOf = async (name: string, scope: Scope, placement: Placement): Promise<Place[]> => {
  if (placement.kind === "path-copy") return pathCopyPlaces(name, placement.copyPath);
  if (placement.kind === "agent-copy") return agentPlaces(name, scope, placement.agents);
  const links = agentPlaces(name, scope, await ownLinkAgents(name, scope));
  return [{ path: canonicalPath(name, scope) }, ...links];
};

const onDisk = async (path: string): Promise<string | undefined> => {
  const stats = await lstat(path, { bigint: true }).catch(() => undefined);
  return stats && `${stats.dev}:${stats.ino}`;
};

// Every place an enabled name can take, because a skill renamed only in case shares them on a disk
// that ignores case.
const enabledPlaces = async (lock: Lockfile, scope: Scope): Promise<Set<string>> => {
  const taken = new Set<string>();
  for (const { name, copyPath } of installedSkills(splitDisabled(lock).enabled)) {
    const places = [
      { path: canonicalPath(name, scope) },
      ...agentPlaces(name, scope, AGENT_IDS),
      ...(copyPath === undefined ? [] : await pathCopyPlaces(name, copyPath)),
    ];
    for (const { path } of places) {
      const id = await onDisk(path);
      if (id !== undefined) taken.add(id);
    }
  }
  return taken;
};

const findLeftovers = async (scope: Scope, lock: Lockfile): Promise<FoundLeftover[]> => {
  const dropped = Object.entries(await readRecord(scope)).filter(
    ([name]) => lock.skills[name] === undefined || lock.skills[name].disabled === true,
  );
  if (dropped.length === 0) return [];
  const taken = await enabledPlaces(lock, scope);
  const found: FoundLeftover[] = [];
  for (const [name, recorded] of dropped) {
    const places: Place[] = [];
    for (const place of await placesOf(name, scope, recorded.placement)) {
      const id = await onDisk(place.path);
      if (id === undefined || taken.has(id)) continue;
      taken.add(id);
      places.push(place);
    }
    found.push({ name, disabled: lock.skills[name] !== undefined, recorded, places });
  }
  return found;
};

// The agents whose skills directory `removeLeftovers` can touch.
export const leftoverAgents = async (scope: Scope, lock: Lockfile): Promise<AgentId[]> => {
  const places = (await findLeftovers(scope, lock)).flatMap((leftover) => leftover.places);
  return AGENT_IDS.filter((id) => places.some(({ agent }) => agent === id));
};

const restoreAll = async (aside: Aside[], cause: unknown): Promise<void> => {
  const failures: string[] = [];
  for (const taken of aside.toReversed()) {
    await taken.restore(cause).catch((e: Error) => failures.push(e.message));
  }
  if (failures.length > 0) throw new Error(failures.join("\n"));
};

// Takes every place away from its path and judges it there, so an edit saved after the first look
// is found before anything is deleted. A mismatch puts all of them back.
const removePlaces = async (
  paths: string[],
  stateAt: (path: string, at: string) => Promise<PlaceState>,
): Promise<{ state: PlaceState; stuck: string[] }> => {
  const aside: Aside[] = [];
  for (const path of paths) {
    let state: PlaceState;
    try {
      const taken = await setAside(path);
      aside.push(taken);
      state = await stateAt(path, taken.path);
    } catch (e) {
      await restoreAll(aside, e);
      throw e;
    }
    if (state !== "unchanged") {
      await restoreAll(aside, new Error(`${displayPath(path)} changed while niksi removed it.`));
      return { state, stuck: [] };
    }
  }
  const stuck = await Promise.all(aside.map((taken) => taken.discard()));
  return { state: "unchanged", stuck: stuck.filter((path) => path !== undefined) };
};

const settle = async (
  { name, recorded, places }: FoundLeftover,
  scope: Scope,
): Promise<{ kind: "removed" } | { kind: "edited" | "not-created"; paths: string[] } | null> => {
  const paths = places.map(({ path }) => path);
  if (paths.length === 0) {
    await forgetSkill(scope, name);
    return null;
  }
  const stateAt = (path: string, at?: string): Promise<PlaceState> =>
    placeState(scope, recorded, path, at);
  const states = await Promise.all(paths.map((path) => stateAt(path)));
  let kind = (["edited", "not-created"] as const).find((state) => states.includes(state));
  if (kind === undefined) {
    const { state, stuck } = await removePlaces(paths, stateAt);
    if (state === "unchanged") {
      await forgetSkill(scope, name);
      if (stuck.length === 0) return { kind: "removed" };
      throw new Error(`could not remove ${stuck.map(displayPath).join(", ")}\nDelete it yourself.`);
    }
    kind = state;
  }
  // Without its record, a directory is unmanaged and `adopt` offers it. A link never is.
  if (kind === "not-created" && recorded.placement.kind !== "link") await forgetSkill(scope, name);
  return { kind, paths };
};

// Deletes only what niksi wrote and nobody changed. The record is untrusted: it names skills, and
// each path is worked out again and proven to be niksi's before it goes.
export const removeLeftovers = async (scope: Scope, lock: Lockfile): Promise<Leftover[]> => {
  const leftovers: Leftover[] = [];
  for (const found of await findLeftovers(scope, lock)) {
    const { name, disabled } = found;
    try {
      const settled = await settle(found, scope);
      if (settled) leftovers.push({ name, disabled, ...settled });
    } catch (error) {
      leftovers.push({ name, disabled, kind: "failed", error });
    }
  }
  return leftovers;
};
