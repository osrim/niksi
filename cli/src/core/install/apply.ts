import { existsSync } from "node:fs";
import { AGENT_IDS, type AgentId } from "./agents.ts";
import type { SkillFile } from "../skill/files.ts";
import { placementOf, type LockEntry, type Lockfile, type Review } from "./lockfile.ts";
import {
  refuseUnmanaged,
  assertSkillsDirSafe,
  copySkill,
  linkedAgents,
  linkSkill,
  writeCanonical,
} from "./link.ts";
import type { Scope } from "../paths.ts";
import type { Revision } from "../source/revision.ts";
import { readDirFiles } from "../skill/files.ts";
import { integrityOf } from "../skill/integrity.ts";
import { materialize, storeEntryPath, type Materialized } from "./store.ts";
import { pathCopyState, refuseUnmanagedPathCopy, writePathCopy } from "./path-copy.ts";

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

export type Destination = { scope: Scope; lock?: Lockfile } & (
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

export const applySkill = async (plan: ApplyPlan, destination: Destination): Promise<Applied> => {
  if (destination.kind === "path-copy") {
    if (destination.scope !== "project") throw new Error("Path copies require project scope.");
    if (!destination.managed) await refuseUnmanagedPathCopy(plan.name, destination.root);
    if (destination.managed && plan.integrity !== undefined) {
      const state = await pathCopyState(plan.name, plan.integrity, destination.root);
      if (!state.missing && !state.modified) {
        return { integrity: plan.integrity, restored: false, leftovers: [] };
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

  const leftovers: string[] = [];
  const collect = (leftover: string | undefined): void => {
    if (leftover !== undefined) leftovers.push(leftover);
  };
  try {
    if (destination.kind === "link") {
      collect(await writeCanonical(plan.name, files, destination.scope));
      for (const agent of destination.agents) await linkSkill(plan.name, destination.scope, agent);
      const agents = await linkAgentsToRecord(plan.name, destination.scope, previous);
      if (agents.length > 0) entry.agents = agents;
    } else if (destination.kind === "agent-copy") {
      const { agents, managed, scope } = destination;
      for (const agent of agents) {
        collect(await copySkill(plan.name, files, scope, agent, managed.includes(agent)));
      }
      Object.assign(entry, {
        copy: true,
        agents: [...new Set([...managed, ...agents])],
      });
    } else {
      collect(await writePathCopy(plan.name, files, destination.root, destination.managed));
      Object.assign(entry, { copy: true, copyPath: destination.root });
    }
  } catch (e) {
    if (leftovers.length > 0) throw new PlacementError(e, leftovers);
    throw e;
  }
  const review = reviewOf(plan, previous, integrity);
  if (review) entry.review = review;
  if (destination.lock) destination.lock.skills[plan.name] = entry;
  return { integrity, restored, leftovers };
};
