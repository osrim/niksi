import type { InstalledSkill } from "../install/destination.ts";
import type { Revision } from "./revision.ts";
import type { CloneOptions } from "./git.ts";
import { sourceFor, type Source, type Upstream } from "./index.ts";
import { namesakeFinder, type FindNamesakes, type Namesakes } from "./namesakes.ts";
import { cooldownLeft, waitsForCooldown, type Cooldown } from "./release-age.ts";

interface Verdict {
  skill: InstalledSkill;
  source: Source;
  upstream: Revision;
  ahead: number;
  age?: number;
}

export interface UnreachableVerdict extends Verdict {
  kind: "unreachable";
  error: string;
}

export interface GoneVerdict extends Verdict {
  kind: "gone";
  namesakes: Namesakes;
}

export interface RewrittenVerdict extends Verdict {
  kind: "rewritten";
  pinnedAs: string;
  expected: string;
  actual: string;
}

export interface PinnedVerdict extends Verdict {
  kind: "pinned";
}

export interface MovedVerdict extends Verdict {
  kind: "moved";
}

// A release newer than the offered one. `dueIn` is the number of seconds until its cooldown ends.
export interface WaitingRelease {
  revision: Revision;
  dueIn: number;
}

export interface OutdatedVerdict extends Verdict {
  kind: "outdated";
  waiting?: boolean;
  newer?: WaitingRelease;
}

export type UpdatableVerdict = MovedVerdict | OutdatedVerdict;

export interface UpToDateVerdict extends Verdict {
  kind: "up-to-date";
}

export type UpdateVerdict =
  | UnreachableVerdict
  | GoneVerdict
  | RewrittenVerdict
  | PinnedVerdict
  | MovedVerdict
  | OutdatedVerdict
  | UpToDateVerdict;

export const computeVerdicts = (
  skills: InstalledSkill[],
  named: string[],
  cooldown: Cooldown,
  clone: CloneOptions = {},
): Promise<UpdateVerdict[]> => {
  const context = { names: new Set(named), cooldown, clone, findNamesakes: namesakeFinder() };
  return Promise.all(skills.map((skill) => verdictOf(skill, context)));
};

interface CheckContext {
  names: Set<string>;
  cooldown: Cooldown;
  clone: CloneOptions;
  findNamesakes: FindNamesakes;
}

const verdictOf = async (skill: InstalledSkill, context: CheckContext): Promise<UpdateVerdict> => {
  const source = sourceFor(skill.source, undefined, context.clone);
  try {
    return await classify(skill, source, context);
  } catch (e) {
    return {
      kind: "unreachable",
      skill,
      source,
      upstream: { track: skill.track },
      ahead: 0,
      error: e instanceof Error ? e.message : String(e),
    };
  }
};

const ageSince = (committedAt: number | undefined, now: number): { age?: number } =>
  committedAt === undefined ? {} : { age: now - committedAt };

const waits = ({ age }: { age?: number }, named: boolean, days: number): boolean =>
  !named && age !== undefined && waitsForCooldown(age, days);

const classify = async (
  skill: InstalledSkill,
  source: Source,
  { names, cooldown, findNamesakes }: CheckContext,
): Promise<UpdateVerdict> => {
  const named = names.has(skill.name);
  const newest = await source.upstream(skill);
  const { revision: upstream, committedAt, ...flags } = newest;
  const verdict = {
    skill,
    source,
    upstream,
    ahead: flags.ahead,
    ...ageSince(committedAt, cooldown.now),
  };
  const rewritten = await rewrittenRef(skill, source);
  if (rewritten) return { kind: "rewritten", ...verdict, ...rewritten };
  if (flags.gone) {
    return { kind: "gone", ...verdict, namesakes: await findNamesakes(skill, source, upstream) };
  }
  if (!flags.outdated && !flags.moved) return { kind: "up-to-date", ...verdict };
  if (skill.track === "pin" && !named) return { kind: "pinned", ...verdict };
  if (flags.moved) return { kind: "moved", ...verdict };
  const waiting = waits(verdict, named, cooldown.days);
  const offered = waiting ? await olderRelease(skill, source, newest, cooldown) : undefined;
  return offered ?? { kind: "outdated", ...verdict, waiting };
};

// Tags only: a skill that follows the branch waits for its head.
const olderRelease = async (
  skill: InstalledSkill,
  source: Source,
  newest: Upstream,
  cooldown: Cooldown,
): Promise<OutdatedVerdict | undefined> => {
  if (newest.revision.tag === undefined || newest.committedAt === undefined) return undefined;
  const older = await source.upstreamPastCooldown(skill, cooldown);
  if (!older?.outdated) return undefined;
  const dueIn = cooldownLeft(cooldown.now - newest.committedAt, cooldown.days);
  return {
    kind: "outdated",
    skill,
    source,
    upstream: older.revision,
    ahead: older.ahead,
    ...ageSince(older.committedAt, cooldown.now),
    waiting: false,
    // With the same files as the offered release, the newest one is a move, which never waits.
    ...(older.tree === newest.tree ? {} : { newer: { revision: newest.revision, dueIn } }),
  };
};

export const holdsBack = (verdict: UpdatableVerdict, names: string[]): boolean =>
  names.length === 0 && verdict.kind === "outdated" && verdict.waiting === true;

interface RewrittenRef {
  pinnedAs: string;
  expected: string;
  actual: string;
}

const rewrittenRef = async (
  skill: InstalledSkill,
  source: Source,
): Promise<RewrittenRef | undefined> => {
  if (skill.track !== "pin" || !skill.pinnedAs || !skill.commit) return;
  try {
    const actual = (await source.resolve(skill.pinnedAs)).commit ?? "";
    return actual === skill.commit
      ? undefined
      : { pinnedAs: skill.pinnedAs, expected: skill.commit, actual };
  } catch {
    return;
  }
};

interface UpdateSelection {
  selected: UpdatableVerdict[];
  skipped: string[];
  needsPrompt: boolean;
}

export const requestedNames = (
  skills: InstalledSkill[],
  names: string[],
  all: boolean,
): string[] | undefined => {
  if (names.length > 0) return names;
  if (!all) return undefined;
  return skills.filter((skill) => skill.track !== "pin").map((skill) => skill.name);
};

export const selectUpdates = (
  candidates: UpdatableVerdict[],
  names: string[],
  all: boolean,
): UpdateSelection => {
  const requested = requestedNames(
    candidates.map((verdict) => verdict.skill),
    names,
    all,
  );
  if (!requested) return { selected: [], skipped: [], needsPrompt: true };
  const selected = candidates.filter(
    (verdict) => requested.includes(verdict.skill.name) && !holdsBack(verdict, names),
  );
  const skipped = requested.filter(
    (name) => !selected.some((verdict) => verdict.skill.name === name),
  );
  return { selected, skipped, needsPrompt: false };
};
