import { nikCommand } from "../core/shell-word.ts";
import type { AgentId } from "../core/install/agents.ts";
import { applySkill, PlacementError, type Applied } from "../core/install/apply.ts";
import {
  installDestination,
  skillInPlace,
  type InstalledSkill,
} from "../core/install/destination.ts";
import { UnreachableError, type FetchProgress } from "../core/source/git.ts";
import { sourceFor, type SkillContent, type Source } from "../core/source/index.ts";
import type { ListedSkill, Listing } from "../core/source/listing.ts";
import type { SkillFile } from "../core/skill/files.ts";
import {
  lockfileText,
  serializeLock,
  writeLock,
  type LoadedLockfile,
} from "../core/install/lockfile.ts";
import { IntegrityError, storeHolds } from "../core/install/store.ts";
import type { Scope } from "../core/paths.ts";
import { scopeFlag } from "../core/install/scope.ts";
import { askConfirm, outro as closeFrame, requireTTY, withSpinner } from "./prompt.ts";
import { logError, logSkillError } from "./report.ts";
import { removeHint, sourceGone, warnLeftover, warnRestored } from "./status.ts";
import { block, dim, safe, skillName, type Printable, type SafeText } from "./style.ts";
import { hideLinksFromGit } from "./destination.ts";
import { plural } from "../core/plural.ts";
import { log } from "./log.ts";
import { withCommitHint } from "./recap.ts";

export interface SkillFiles {
  skill: ListedSkill;
  files: SkillFile[];
}

export const withFileCount =
  (message: Printable, show: (message: Printable) => void): FetchProgress =>
  (done, total) =>
    show(safe`${message} (${done} of ${plural(total, "file")})`);

export interface WantedFiles {
  source: Source;
  contents: SkillContent[];
}

// The error of each source that cannot be reached, by source id.
export type Unreachable = ReadonlyMap<string, UnreachableError>;

interface Prefetched {
  fetched: number;
  unreachable: Unreachable;
}

// One request per source. After any failure but an unreachable source, such as one missing file,
// the read of each skill fetches that skill alone, so only the broken skill fails.
export const prefetchSkills = async (
  wanted: WantedFiles[],
  show: (message: Printable) => void,
): Promise<Prefetched> => {
  let fetched = 0;
  const unreachable = new Map<string, UnreachableError>();
  for (const skills of Map.groupBy(wanted, ({ source }) => source.id).values()) {
    const { source } = skills[0]!;
    const message = safe`Fetching ${plural(skills.length, "skill")} from ${source.display}`;
    show(message);
    try {
      await source.prefetch(
        skills.flatMap(({ contents }) => contents),
        withFileCount(message, show),
      );
      fetched += skills.length;
    } catch (error) {
      if (error instanceof UnreachableError) unreachable.set(source.id, error);
    }
  }
  return { fetched, unreachable };
};

export const fetchSkillFiles = (
  { source, rev }: Pick<Listing, "source" | "rev">,
  skills: ListedSkill[],
): Promise<SkillFiles[]> => {
  const message = safe`Fetching ${plural(skills.length, "skill")} from ${source.display}`;
  return withSpinner(
    message,
    async (show) => {
      await source.prefetch(
        skills.map(({ path }) => ({ commit: rev.commit, path })),
        withFileCount(message, show),
      );
      const fetched: SkillFiles[] = [];
      for (const skill of skills) {
        fetched.push({ skill, files: await source.fetchFiles(rev.commit, skill.path) });
      }
      return fetched;
    },
    (fetched) => safe`Fetched ${plural(fetched.length, "skill")} from ${source.display}`,
  );
};

type LocalSourceState = "changed" | "gone";

class LocalSourceError extends Error {
  constructor(readonly state: LocalSourceState) {
    super(`local source ${state}`);
  }
}

const updateHint = (name: string, scope: Scope): SafeText =>
  safe`Run ${dim(nikCommand("update", [name], [scopeFlag(scope).trim()]))} to review the new content.`;

interface RestoreFailure {
  reason: string;
  remedy?: SafeText;
}

const LOCAL_SOURCE_FAILURE: Record<
  LocalSourceState,
  (entry: InstalledSkill, scope: Scope) => RestoreFailure
> = {
  changed: ({ name }, scope) => ({
    reason: "source changed since niksi-lock.json",
    remedy: updateHint(name, scope),
  }),
  gone: ({ name, path }, scope) => ({
    reason: String(safe`${sourceGone(path)}.`),
    remedy: removeHint(name, scope),
  }),
};

// An error here is left to `restoreSkill`, which reports it for its own entry.
const needsFetch = async (
  entry: InstalledSkill,
  scope: Scope,
  agents: AgentId[],
): Promise<boolean> => {
  if (sourceFor(entry.source).kind === "local") return false;
  try {
    if (await storeHolds(entry.source, entry.name, entry.integrity)) return false;
    return entry.copyPath === undefined || !(await skillInPlace(entry, scope, agents));
  } catch {
    return false;
  }
};

// Call it before `restoreSkill` runs for each entry, and pass it the result. One source then gives
// one fetch, or one failed attempt.
export const fetchForRestore = async (
  entries: InstalledSkill[],
  scope: Scope,
  agents: AgentId[],
): Promise<Unreachable> => {
  const needed = await Promise.all(entries.map((entry) => needsFetch(entry, scope, agents)));
  const wanted = entries
    .filter((_, index) => needed[index])
    .map(({ source, commit, path }) => ({
      source: sourceFor(source),
      contents: [{ commit, path }],
    }));
  if (wanted.length === 0) return new Map();
  const all = plural(wanted.length, "skill");
  const { unreachable } = await withSpinner(
    `Fetching ${all}`,
    (show) => prefetchSkills(wanted, show),
    ({ fetched }) => {
      if (fetched === 0) return null;
      return fetched === wanted.length ? `Fetched ${all}` : `Fetched ${fetched} of ${all}`;
    },
  );
  return unreachable;
};

interface RestoreOptions {
  discardEdits?: boolean;
  unreachable?: Unreachable;
}

export const restoreSkill = async (
  entry: InstalledSkill,
  scope: Scope,
  agents: AgentId[],
  { discardEdits = false, unreachable }: RestoreOptions = {},
): Promise<Applied> => {
  const destination = await installDestination(entry, scope, agents);
  const source = sourceFor(entry.source);
  // The store may still hold the recorded content after the local source moved on.
  if (source.kind === "local") {
    const { gone, outdated } = await source.upstream(entry);
    if (gone || outdated) throw new LocalSourceError(gone ? "gone" : "changed");
  }
  const plan = {
    name: entry.name,
    source: entry.source,
    path: entry.path,
    root: entry.root,
    revision: entry,
    integrity: entry.integrity,
    files: () => {
      const error = unreachable?.get(source.id);
      return error ? Promise.reject(error) : source.fetchFiles(entry.commit, entry.path);
    },
  };
  return applySkill(plan, { ...destination, keepEdits: !discardEdits });
};

const restoreFailure = (entry: InstalledSkill, scope: Scope, error: unknown): RestoreFailure => {
  if (error instanceof LocalSourceError) return LOCAL_SOURCE_FAILURE[error.state](entry, scope);
  if (!(error instanceof IntegrityError)) return { reason: (error as Error).message };
  return {
    reason: [
      "source files do not match niksi-lock.json",
      `  expected  ${error.expected}`,
      `  actual    ${error.actual}`,
    ].join("\n"),
    remedy:
      sourceFor(entry.source).kind === "local"
        ? updateHint(entry.name, scope)
        : safe`Run \`nik add\` to re-review the content.`,
  };
};

// The text for a run report. Its readers escape an error message themselves.
export const restoreErrorText = (entry: InstalledSkill, scope: Scope, error: unknown): string => {
  const { reason, remedy } = restoreFailure(entry, scope, error);
  return remedy === undefined ? reason : `${reason}\n${String(remedy)}`;
};

export const reportRestoreError = (entry: InstalledSkill, scope: Scope, error: unknown): void => {
  const { reason, remedy } = restoreFailure(entry, scope, error);
  const message = safe`${skillName(entry.name)}: ${block(reason)}`;
  logError(remedy === undefined ? message : safe`${message}\n${remedy}`);
};

interface ConfirmOptions {
  yes?: boolean | undefined;
  command: string;
  initialValue?: boolean;
}

export const confirm = (message: Printable, options: ConfirmOptions): Promise<boolean> => {
  if (options.yes) return Promise.resolve(true);
  requireTTY(`nik ${options.command} needs confirmation`, "Pass -y to proceed.");
  return askConfirm({ message, initialValue: options.initialValue ?? true });
};

interface Landing<T> {
  items: T[];
  name: (item: T) => string;
  apply: (item: T) => Promise<LandingResult>;
  onError?: (item: T, error: unknown) => void;
  spinner?: (item: T) => Printable | null;
  scope: Scope;
  lock: LoadedLockfile | null;
  quiet?: boolean;
}

interface LandingResult {
  // Without it, the skill gets no result line, because the command prints a recap instead.
  success?: Printable;
  restored?: boolean;
  leftovers?: string[];
}

export interface Landed {
  applied: number;
  failed: number;
  lockfileChanged: boolean;
}

const landOne = async <T>(
  item: T,
  { name, apply, onError, spinner, quiet = false }: Landing<T>,
): Promise<boolean> => {
  try {
    const message = spinner?.(item);
    const result = message
      ? await withSpinner(
          message,
          () => apply(item),
          (outcome) =>
            outcome.success === undefined
              ? null
              : safe`${skillName(name(item))}: ${outcome.success}`,
        )
      : await apply(item);
    if (result.restored) warnRestored(name(item));
    for (const leftover of result.leftovers ?? []) warnLeftover(name(item), leftover);
    if (!message && !quiet && result.success !== undefined) {
      log.success(safe`${skillName(name(item))}: ${result.success}`);
    }
    return true;
  } catch (e) {
    if (onError) onError(item, e);
    else logSkillError(name(item), e);
    if (e instanceof PlacementError) {
      for (const leftover of e.leftovers) warnLeftover(name(item), leftover);
    }
    return false;
  }
};

export const land = async <T>(landing: Landing<T>): Promise<Landed> => {
  const { items, scope, lock } = landing;
  const before = lock === null ? null : await lockfileText(lock);
  let applied = 0;
  for (const item of items) {
    if (await landOne(item, landing)) applied++;
  }
  const lockfileChanged = lock !== null && serializeLock(lock.lock) !== before;
  if (lock) await writeLock(lock);
  await hideLinksFromGit(scope);
  return { applied, failed: items.length - applied, lockfileChanged };
};

interface ClosingLanding<T> extends Landing<T> {
  // The last line. The commit hint joins it when it applies.
  outro: (landed: Landed) => string;
}

// For a command without a run report: it also prints the last line and exits 1 when an item failed.
export const landAndClose = async <T>({ outro, ...landing }: ClosingLanding<T>): Promise<void> => {
  const landed = await land(landing);
  if (landed.failed > 0) process.exitCode = 1;
  closeFrame(withCommitHint(outro(landed), landing.scope, landed.lockfileChanged));
};
