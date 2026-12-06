import * as p from "@clack/prompts";
import { nikCommand } from "../core/shell-word.ts";
import type { AgentId } from "../core/install/agents.ts";
import { applySkill, PlacementError, type Applied } from "../core/install/apply.ts";
import {
  clearFailedRestore,
  installDestination,
  type InstalledSkill,
} from "../core/install/destination.ts";
import type { DiscoveredSkill } from "../core/source/discover.ts";
import { sourceFor, type Source } from "../core/source/index.ts";
import type { SkillFile } from "../core/skill/files.ts";
import {
  lockfileText,
  serializeLock,
  writeLock,
  type LoadedLockfile,
} from "../core/install/lockfile.ts";
import { IntegrityError } from "../core/install/store.ts";
import type { Scope } from "../core/paths.ts";
import { scopeFlag } from "../core/install/scope.ts";
import {
  failNoTTY,
  isInteractive,
  markFailed,
  outro as closeFrame,
  unwrap,
  withSpinner,
} from "./prompt.ts";
import { logError, logSkillError } from "./report.ts";
import { removeHint, sourceGone, warnLeftover, warnRestored } from "./status.ts";
import { dim, skillName } from "./style.ts";
import { hideLinksFromGit } from "./destination.ts";
import { plural } from "../core/plural.ts";
import { log } from "./log.ts";
import { withCommitHint } from "./recap.ts";

export interface SkillFiles {
  skill: DiscoveredSkill;
  files: SkillFile[];
}

export const fetchSkillFiles = (
  source: Source,
  rev: string | undefined,
  skills: DiscoveredSkill[],
): Promise<SkillFiles[]> =>
  withSpinner(
    `Fetching ${plural(skills.length, "skill")} from ${source.display}`,
    async () => {
      const fetched: SkillFiles[] = [];
      for (const skill of skills) {
        fetched.push({ skill, files: await source.fetchFiles(rev, skill.path) });
      }
      return fetched;
    },
    (fetched) => `Fetched ${plural(fetched.length, "skill")} from ${source.display}`,
  );

type LocalSourceState = "changed" | "gone";

class LocalSourceError extends Error {
  constructor(readonly state: LocalSourceState) {
    super(`local source ${state}`);
  }
}

const updateHint = (name: string, scope: Scope): string =>
  `Run ${dim(nikCommand("update", [name], [scopeFlag(scope).trim()]))} to review the new content.`;

const LOCAL_SOURCE_REPORT: Record<
  LocalSourceState,
  (entry: InstalledSkill, scope: Scope) => string
> = {
  changed: ({ name }, scope) => `source changed since niksi-lock.json\n${updateHint(name, scope)}`,
  gone: ({ name, path }, scope) => `${sourceGone(path)}.\n${removeHint(name, scope)}`,
};

export const restoreSkill = async (
  entry: InstalledSkill,
  scope: Scope,
  agents: AgentId[],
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
    files: () => source.fetchFiles(entry.commit, entry.path),
  };
  try {
    return await applySkill(plan, destination);
  } catch (error) {
    if (entry.disabled === true) await clearFailedRestore(entry.name, destination);
    throw error;
  }
};

export const restoreErrorText = (entry: InstalledSkill, scope: Scope, error: unknown): string => {
  if (error instanceof LocalSourceError) return LOCAL_SOURCE_REPORT[error.state](entry, scope);
  if (!(error instanceof IntegrityError)) return (error as Error).message;
  return [
    "source files do not match niksi-lock.json",
    `  expected  ${error.expected}`,
    `  actual    ${error.actual}`,
    sourceFor(entry.source).kind === "local"
      ? updateHint(entry.name, scope)
      : "Run `nik add` to re-review the content.",
  ].join("\n");
};

export const reportRestoreError = (entry: InstalledSkill, scope: Scope, error: unknown): void => {
  logError(`${skillName(entry.name)}: ${restoreErrorText(entry, scope, error)}`);
};

interface ConfirmOptions {
  yes?: boolean | undefined;
  command: string;
  initialValue?: boolean;
}

export const confirm = async (message: string, options: ConfirmOptions): Promise<boolean> => {
  if (options.yes) return true;
  if (!isInteractive()) {
    failNoTTY(`nik ${options.command} needs confirmation`, "Pass -y to proceed.");
  }
  return unwrap(await p.confirm({ message, initialValue: options.initialValue ?? true }));
};

interface LandingSummary {
  applied: number;
  failed: number;
}

interface Landing<T> {
  items: T[];
  name: (item: T) => string;
  apply: (item: T) => Promise<LandingResult>;
  onError?: (item: T, error: unknown) => void;
  spinner?: (item: T) => string | null;
  scope: Scope;
  lock: LoadedLockfile | null;
  // Without it, the command prints its own last line. The commit hint joins the line when it applies.
  outro?: (summary: LandingSummary) => string;
  quiet?: boolean;
}

interface LandingResult {
  // Without it, the skill gets no result line, because the command prints a recap instead.
  success?: string;
  restored?: boolean;
  leftovers?: string[];
}

export interface Landed {
  applied: number;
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
            outcome.success === undefined ? null : `${skillName(name(item))}: ${outcome.success}`,
        )
      : await apply(item);
    if (result.restored) warnRestored(name(item));
    for (const leftover of result.leftovers ?? []) warnLeftover(name(item), leftover);
    if (!message && !quiet && result.success !== undefined) {
      log.success(`${skillName(name(item))}: ${result.success}`);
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
  const { items, scope, lock, outro } = landing;
  const before = lock === null ? null : await lockfileText(lock);
  let applied = 0;
  for (const item of items) {
    if (await landOne(item, landing)) applied++;
  }
  const failed = items.length - applied;
  if (failed > 0) markFailed();
  const lockfileChanged = lock !== null && serializeLock(lock.lock) !== before;
  if (lock) await writeLock(lock);
  await hideLinksFromGit(scope);
  if (outro) closeFrame(withCommitHint(outro({ applied, failed }), scope, lockfileChanged));
  return { applied, lockfileChanged };
};
