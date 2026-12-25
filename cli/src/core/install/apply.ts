import { existsSync } from "node:fs";
import { lstat, rm } from "node:fs/promises";
import { AGENT_IDS, type AgentId } from "./agents.ts";
import type { SkillFile } from "../skill/files.ts";
import { nikCommand } from "../shell-word.ts";
import { holdsOwnSource, targetPaths } from "./destination.ts";
import {
  directoryState,
  endProofs,
  recordOf,
  recordSkill,
  wroteLink,
  type WrittenPlace,
} from "./install-record.ts";
import { placementOf, type LockEntry, type Lockfile, type Review } from "./lockfile.ts";
import {
  refuseUnmanaged,
  refusePresent,
  assertSkillsDirSafe,
  canonicalPath,
  copySkill,
  displayPath,
  leadsToCanonical,
  linkedAgents,
  linkReachesCanonical,
  linkSkill,
  skillPath,
  asideRemedy,
  writeCanonical,
} from "./link.ts";
import type { Scope } from "../paths.ts";
import { revisionLabel, type Revision } from "../source/revision.ts";
import { readDirFiles } from "../skill/files.ts";
import { holdsOnly, integrityOf, integrityOfDir } from "../skill/integrity.ts";
import { canGo } from "./can-go.ts";
import type { PreviousCheck, Written } from "./replace.ts";
import { present, unmanagedError } from "./target.ts";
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
// failure removes only the targets this attempt created. `keepEdits` refuses to replace a directory
// that changed since niksi wrote it, for a write that nobody was asked about.
export type Destination = {
  scope: Scope;
  lock?: Lockfile;
  createOnly?: boolean;
  keepEdits?: boolean;
} &
  // `managed` when the lockfile entry owns the canonical copy, so a write may replace it.
  (
    | { kind: "link"; agents: AgentId[]; managed?: boolean }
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

// A link into niksi's folder that this write would replace, and that niksi did not make.
const refuseForeignLinks = async (name: string, scope: Scope, agents: AgentId[]): Promise<void> => {
  const recorded = await recordOf(scope, name);
  for (const agent of agents) {
    const path = skillPath(name, scope, agent);
    if (!present(path) || (await leadsToCanonical(name, scope, agent))) continue;
    if (!(await wroteLink(scope, recorded, path))) throw unmanagedError(displayPath(path));
  }
};

// The lockfile does not track this canonical copy, so it is the user's, unless nothing is lost when
// niksi writes there.
const refuseUntrackedCanonical = async (
  { name, source, path }: ApplyPlan,
  scope: Scope,
  integrity: string,
): Promise<void> => {
  const folder = canonicalPath(name, scope);
  if (!present(folder)) return;
  const now = await integrityOfDir(folder).catch(() => undefined);
  if (now === integrity) return;
  const recorded = await recordOf(scope, name);
  if (now !== undefined && (await directoryState(scope, recorded, folder)) === "unchanged") {
    const skill = { name, source, path, integrity: now };
    const next = { source, path };
    if ((await canGo(skill, { scope, folders: [folder], next })).kind === "goes") return;
  }
  throw new Error(
    `niksi skipped this skill because ${displayPath(folder)} exists but is unmanaged.\n${asideRemedy(folder)}`,
  );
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
  readonly written: WrittenPlace[] = [];
  private readonly created: Created[] = [];

  constructor(private readonly createOnly: boolean) {}

  // `integrity` is the content of a directory. A link has none.
  async write(
    path: string,
    integrity: string | undefined,
    write: () => Promise<Written>,
  ): Promise<void> {
    if (this.createOnly) refusePresent(path);
    const { identity, leftover } = await write();
    this.written.push({ path, identity, integrity });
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

const checksFor = async (
  name: string,
  destination: Destination,
  integrity: string,
): Promise<(path: string) => PreviousCheck | undefined> => {
  const untracked = destination.kind === "link" && !destination.managed;
  if (destination.keepEdits !== true && !untracked) return () => undefined;
  const { scope } = destination;
  const recorded = await recordOf(scope, name);
  // A dangling link holds no files. One write can restore what the link of another agent leads to,
  // so this looks before the first write.
  const missing = (await targetPaths(name, destination)).filter((path) => !existsSync(path));
  return (path) => async (previous) =>
    (missing.includes(path) && (await lstat(previous)).isSymbolicLink()) ||
    (await holdsOnly(previous, integrity)) ||
    (await directoryState(scope, recorded, path, previous)) === "unchanged";
};

// The files are right and something else is there too, such as `node_modules`, or the directory is a
// link. A rewrite would only lose that.
const holdsMore = async (path: string, integrity: string): Promise<boolean> =>
  existsSync(path) &&
  (await integrityOfDir(path)) === integrity &&
  !(await holdsOnly(path, integrity));

const isRealDirectory = async (path: string): Promise<boolean> =>
  (await lstat(path).catch(() => undefined))?.isDirectory() === true;

// A write replaces a whole folder: with it goes a skill that someone put inside, or the only copy of
// a skill that came from another source.
const refuseLoss = async (
  { name, source, path }: ApplyPlan,
  integrity: string,
  destination: Destination,
): Promise<void> => {
  const { scope } = destination;
  const next = { source, path };
  const recorded = destination.lock?.skills[name] ?? { ...next, integrity };
  for (const folder of await targetPaths(name, destination)) {
    if (!(await isRealDirectory(folder)) || (await integrityOfDir(folder)) === integrity) continue;
    const verdict = await canGo({ name, ...recorded }, { scope, folders: [folder], next });
    if (verdict.kind === "goes") continue;
    if (verdict.kind === "only-copy") {
      throw new Error(
        `not written, because ${displayPath(folder)} is the only copy of a skill from another source.\n${asideRemedy(folder)}`,
      );
    }
    const command = nikCommand("remove", [name], [scope === "global" ? "-g" : "-p"]);
    throw new Error(
      `not written, because another skill lies in ${displayPath(verdict.inside)}.\nRun \`${command}\` to stop tracking it and keep the files.`,
    );
  }
};

const place = async (
  name: string,
  files: SkillFile[],
  destination: Destination,
  entry: LockEntry,
  placed: PlacementAttempt,
): Promise<void> => {
  const { scope } = destination;
  const { integrity } = entry;
  const checkFor = await checksFor(name, destination, integrity);
  // A real folder with the right files and more, such as the `.git` of a skill you wrote.
  const isUpToDate = async (path: string): Promise<boolean> =>
    !destination.createOnly && (await isRealDirectory(path)) && (await holdsMore(path, integrity));
  if (destination.kind === "link") {
    const canonical = canonicalPath(name, scope);
    if (destination.createOnly || !(await holdsMore(canonical, integrity))) {
      await placed.write(canonical, integrity, () =>
        writeCanonical(name, files, scope, checkFor(canonical)),
      );
    }
    for (const agent of destination.agents) {
      // Only a link that niksi makes gets a proof, so a working link stays as it is.
      if (!destination.createOnly && (await linkReachesCanonical(name, scope, agent))) continue;
      await placed.write(skillPath(name, scope, agent), undefined, () =>
        linkSkill(name, scope, agent),
      );
    }
    const agents = await linkAgentsToRecord(name, scope, destination.lock?.skills[name]);
    if (agents.length > 0) entry.agents = agents;
  } else if (destination.kind === "agent-copy") {
    const { agents, managed } = destination;
    for (const agent of agents) {
      const path = skillPath(name, scope, agent);
      if (await isUpToDate(path)) continue;
      const replaces = managed.includes(agent) && (checkFor(path) ?? true);
      await placed.write(path, integrity, () => copySkill(name, files, scope, agent, replaces));
    }
    Object.assign(entry, { copy: true, agents: [...new Set([...managed, ...agents])] });
  } else {
    const { root, managed } = destination;
    const path = await pathCopyTarget(name, root);
    const replaces = managed && (checkFor(path) ?? true);
    if (!(await isUpToDate(path))) {
      await placed.write(path, integrity, () => writePathCopy(name, files, root, replaces));
    }
    Object.assign(entry, { copy: true, copyPath: root });
  }
};

const entryOf = (plan: ApplyPlan, integrity: string): LockEntry => ({
  source: plan.source,
  path: plan.path,
  ...(plan.root ? { root: plan.root } : {}),
  ...plan.revision,
  integrity,
});

const recordPlaces = async (
  { name, revision }: ApplyPlan,
  entry: LockEntry,
  scope: Scope,
  written: WrittenPlace[],
): Promise<void> => {
  // A skill that is its own source has no other copy, so niksi never counts as its writer.
  const own = await holdsOwnSource({ name, ...entry }, scope);
  if (own) await endProofs(scope, name);
  await recordSkill(scope, name, revisionLabel(revision), entry, own ? [] : written);
};

export const applySkill = async (plan: ApplyPlan, destination: Destination): Promise<Applied> => {
  if (destination.kind === "path-copy") {
    if (destination.scope !== "project") throw new Error("Path copies require project scope.");
    if (!destination.managed) await refuseUnmanagedPathCopy(plan.name, destination.root);
    if (destination.managed && plan.integrity !== undefined) {
      const { integrity } = plan;
      const state = await pathCopyState(plan.name, integrity, destination.root);
      if (!state.missing && !state.modified) {
        const entry: LockEntry = { ...entryOf(plan, integrity), copyPath: destination.root };
        await recordPlaces(plan, entry, destination.scope, []);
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
    if (destination.kind === "link") {
      await refuseForeignLinks(plan.name, destination.scope, destination.agents);
    }
  }

  const { integrity, restored, files } = await ensureStoreEntry(plan);
  if (destination.kind === "link" && !destination.managed) {
    await refuseUntrackedCanonical(plan, destination.scope, integrity);
  }
  await refuseLoss(plan, integrity, destination);
  const previous = destination.lock?.skills[plan.name];
  const entry = entryOf(plan, integrity);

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
  await recordPlaces(plan, entry, destination.scope, placed.written);
  if (destination.lock) destination.lock.skills[plan.name] = entry;
  return { integrity, restored, leftovers };
};
