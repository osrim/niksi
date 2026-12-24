import * as p from "@clack/prompts";
import { nikCommand } from "../core/shell-word.ts";
import type { AgentId } from "../core/install/agents.ts";
import { applySkill, PlacementError, type Applied } from "../core/install/apply.ts";
import { installDestination, type InstalledSkill } from "../core/install/destination.ts";
import { sourceFor } from "../core/source/index.ts";
import type { ListedSkill, Listing } from "../core/source/listing.ts";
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
import { outro as closeFrame, requireTTY, unwrap, withSpinner } from "./prompt.ts";
import { logError, logSkillError } from "./report.ts";
import { removeHint, sourceGone, warnLeftover, warnRestored } from "./status.ts";
import { dim, skillName } from "./style.ts";
import { hideLinksFromGit } from "./destination.ts";
import { plural } from "../core/plural.ts";
import { log } from "./log.ts";
import { withCommitHint } from "./recap.ts";

export interface SkillFiles {
  skill: ListedSkill;
  files: SkillFile[];
}

export const fetchSkillFiles = (
  { source, rev }: Pick<Listing, "source" | "rev">,
  skills: ListedSkill[],
): Promise<SkillFiles[]> =>
  withSpinner(
    `Fetching ${plural(skills.length, "skill")} from ${source.display}`,
    async () => {
      const fetched: SkillFiles[] = [];
      for (const skill of skills) {
        fetched.push({ skill, files: await source.fetchFiles(rev.commit, skill.path) });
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
  return applySkill(plan, destination);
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
  requireTTY(`nik ${options.command} needs confirmation`, "Pass -y to proceed.");
  return unwrap(await p.confirm({ message, initialValue: options.initialValue ?? true }));
};

interface Landing<T> {
  items: T[];
  name: (item: T) => string;
  apply: (item: T) => Promise<LandingResult>;
  onError?: (item: T, error: unknown) => void;
  spinner?: (item: T) => string | null;
  scope: Scope;
  lock: LoadedLockfile | null;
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
