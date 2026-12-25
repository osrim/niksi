import { existsSync } from "node:fs";
import { lstat, rm } from "node:fs/promises";
import { AGENT_IDS, type AgentId } from "./agents.ts";
import type { SkillFile } from "../skill/files.ts";
import { holdsOwnSource } from "./destination.ts";
import { recordSkill } from "./install-record.ts";
import {
  placementOf,
  type LockEntry,
  type Lockfile,
  type Placement,
  type Review,
} from "./lockfile.ts";
import {
  refuseUnmanaged,
  refusePresent,
  assertSkillsDirSafe,
  canonicalPath,
  copySkill,
  linkedAgents,
  linkSkill,
  skillPath,
  writeCanonical,
} from "./link.ts";
import type { Scope } from "../paths.ts";
import { revisionLabel, type Revision } from "../source/revision.ts";
import { readDirFiles } from "../skill/files.ts";
import { integrityOf } from "../skill/integrity.ts";
import { materialize, storeEntryPath, type Materialized } from "./store.ts";
import {
  pathCopyState,
  pathCopyTarget,
  refuseUnmanagedPathCopy,
  writePathCopy,
} from "./path-copy.ts";

interface ApplyPlan {
  name: string;
  source: string;
  path: string;
  root?: string | undefined;
  revision: Revision;
  integrity?: string;
  files: () => Promise<SkillFile[]>;
  // Set when this write passed the gate: the rules of the critical findings it approved.
  acceptedRules?: string[];
}

// `createOnly` marks a location the skill gave up: each write must create its target, and a
// failure removes only the targets this attempt created.
export type Destination = { scope: Scope; lock?: Lockfile; createOnly?: boolean } & (
  | { kind: "link"; agents: AgentId[] }
  | { kind: "agent-copy"; agents: AgentId[]; managed: AgentId[] }
  | { kind: "path-copy"; root: string; managed: boolean }
);

const ensureStoreEntry = async (
  plan: ApplyPlan,
): Promise<Materialized & { files: SkillFile[] }> => {
  if (plan.integrity !== undefined) {
    const entry = storeEntryPath(plan.source, plan.name, plan.integrity);
    if (existsSync(entry)) {
      const files = await readDirFiles(entry);
      if (integrityOf(files) === plan.integrity) {
        return { entry, integrity: plan.integrity, restored: false, files };
      }
    }
  }
  const files = await plan.files();
  return { ...(await materialize(plan.source, plan.name, files, plan.integrity)), files };
};

const refuseAgentTargets = async (
  name: string,
  scope: Scope,
  agents: AgentId[],
  managed: AgentId[],
): Promise<void> => {
  for (const agent of agents) {
    await assertSkillsDirSafe(scope, agent);
    if (!managed.includes(agent)) await refuseUnmanaged(name, scope, agent);
  }
};

// A review holds only for the integrity it was given for.
const reviewOf = (
  plan: ApplyPlan,
  previous: LockEntry | undefined,
  integrity: string,
): Review | undefined => {
  const kept = previous?.integrity === integrity ? previous.review : undefined;
  if (plan.acceptedRules === undefined) return kept;
  const review: Review = {
    ...(plan.acceptedRules.length > 0 ? { acceptedRules: plan.acceptedRules } : {}),
    ...(kept?.external ? { external: kept.external } : {}),
  };
  return Object.keys(review).length > 0 ? review : undefined;
};

const recordedLinkAgents = (previous: LockEntry | undefined): AgentId[] => {
  if (previous === undefined) return [];
  const placement = placementOf(previous);
  return placement.kind === "link" ? placement.agents : [];
};

const linkAgentsToRecord = async (
  name: string,
  scope: Scope,
  previous: LockEntry | undefined,
): Promise<AgentId[]> => {
  const agents = new Set([...recordedLinkAgents(previous), ...(await linkedAgents(name, scope))]);
  return AGENT_IDS.filter((agent) => agents.has(agent));
};

export class PlacementError extends Error {
  constructor(
    cause: unknown,
    readonly leftovers: string[],
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

export interface Applied {
  integrity: string;
  restored: boolean;
  leftovers: string[];
}

interface Created {
  path: string;
  dev: number;
  ino: number;
}

// What one attempt wrote: its targets, the ones it created, and work directories it could not remove.
class PlacementAttempt {
  readonly leftovers: string[] = [];
  readonly written: string[] = [];
  private readonly created: Created[] = [];

  constructor(private readonly createOnly: boolean) {}

  async write(path: string, write: () => Promise<string | undefined | void>): Promise<void> {
    if (this.createOnly) refusePresent(path);
    const leftover = await write();
    this.written.push(path);
    if (leftover) this.leftovers.push(leftover);
    if (this.createOnly) {
      const { dev, ino } = await lstat(path);
      this.created.push({ path, dev, ino });
    }
  }

  // A target that something else replaced after this attempt created it stays.
  async removeCreated(): Promise<void> {
    for (const { path, dev, ino } of this.created.toReversed()) {
      const now = await lstat(path).catch(() => undefined);
      if (now?.dev === dev && now.ino === ino) await rm(path, { recursive: true, force: true });
    }
  }
}

const place = async (
  name: string,
  files: SkillFile[],
  destination: Destination,
  entry: LockEntry,
  placed: PlacementAttempt,
): Promise<void> => {
  const { scope } = destination;
  if (destination.kind === "link") {
    await placed.write(canonicalPath(name, scope), () => writeCanonical(name, files, scope));
    for (const agent of destination.agents) {
      await placed.write(skillPath(name, scope, agent), () => linkSkill(name, scope, agent));
    }
    const agents = await linkAgentsToRecord(name, scope, destination.lock?.skills[name]);
    if (agents.length > 0) entry.agents = agents;
  } else if (destination.kind === "agent-copy") {
    const { agents, managed } = destination;
    for (const agent of agents) {
      await placed.write(skillPath(name, scope, agent), () =>
        copySkill(name, files, scope, agent, managed.includes(agent)),
      );
    }
    Object.assign(entry, { copy: true, agents: [...new Set([...managed, ...agents])] });
  } else {
    const { root, managed } = destination;
    await placed.write(await pathCopyTarget(name, root), () =>
      writePathCopy(name, files, root, managed),
    );
    Object.assign(entry, { copy: true, copyPath: root });
  }
};

export const applySkill = async (plan: ApplyPlan, destination: Destination): Promise<Applied> => {
  if (destination.kind === "path-copy") {
    if (destination.scope !== "project") throw new Error("Path copies require project scope.");
    if (!destination.managed) await refuseUnmanagedPathCopy(plan.name, destination.root);
    if (destination.managed && plan.integrity !== undefined) {
      const { integrity } = plan;
      const state = await pathCopyState(plan.name, integrity, destination.root);
      if (!state.missing && !state.modified) {
        const placement: Placement = { kind: "path-copy", copyPath: destination.root };
        const label = revisionLabel(plan.revision);
        await recordSkill(destination.scope, plan.name, { integrity, label, placement }, []);
        return { integrity, restored: false, leftovers: [] };
      }
    }
  } else {
    const managed = destination.kind === "agent-copy" ? destination.managed : [];
    if (
      destination.kind === "agent-copy" &&
      managed.length === 0 &&
      destination.agents.length === 0
    ) {
      throw new Error("An agent copy must name at least one agent.");
    }
    await refuseAgentTargets(plan.name, destination.scope, destination.agents, managed);
  }

  const { integrity, restored, files } = await ensureStoreEntry(plan);
  const previous = destination.lock?.skills[plan.name];
  const entry: LockEntry = {
    source: plan.source,
    path: plan.path,
    ...(plan.root ? { root: plan.root } : {}),
    ...plan.revision,
    integrity,
  };

  const placed = new PlacementAttempt(destination.createOnly === true);
  try {
    await place(plan.name, files, destination, entry, placed);
  } catch (e) {
    await placed.removeCreated();
    if (placed.leftovers.length > 0) throw new PlacementError(e, placed.leftovers);
    throw e;
  }
  const leftovers = placed.leftovers;
  const review = reviewOf(plan, previous, integrity);
  if (review) entry.review = review;
  if (destination.lock) destination.lock.skills[plan.name] = entry;
  // A skill that is its own source has no other copy, so `install` must never delete it.
  const own = await holdsOwnSource({ name: plan.name, ...entry }, destination.scope);
  await recordSkill(
    destination.scope,
    plan.name,
    { integrity, label: revisionLabel(plan.revision), placement: placementOf(entry) },
    own ? [] : placed.written,
  );
  return { integrity, restored, leftovers };
};
