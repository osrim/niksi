import * as p from "@clack/prompts";
import type { AgentId } from "../core/install/agents.ts";
import { applySkill, PlacementError, type Applied } from "../core/install/apply.ts";
import { installDestination, type InstalledSkill } from "../core/install/destination.ts";
import type { DiscoveredSkill } from "../core/source/discover.ts";
import { sourceFor, type Source } from "../core/source/index.ts";
import type { SkillFile } from "../core/skill/files.ts";
import { writeLock, type LoadedLockfile } from "../core/install/lockfile.ts";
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
  `Run ${dim(`nik update ${name}${scopeFlag(scope)}`)} to review the new content.`;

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
  return applySkill(
    {
      name: entry.name,
      source: entry.source,
      path: entry.path,
      root: entry.root,
      revision: entry,
      integrity: entry.integrity,
      files: () => source.fetchFiles(entry.commit, entry.path),
    },
    destination,
  );
};

export const reportRestoreError = (entry: InstalledSkill, scope: Scope, error: unknown): void => {
  const { name } = entry;
  if (error instanceof LocalSourceError) {
    logError(`${skillName(name)}: ${LOCAL_SOURCE_REPORT[error.state](entry, scope)}`);
    return;
  }
  if (!(error instanceof IntegrityError)) {
    logSkillError(name, error);
    return;
  }
  logError(
    [
      `${skillName(name)}: source files do not match niksi-lock.json`,
      `  expected  ${error.expected}`,
      `  actual    ${error.actual}`,
      sourceFor(entry.source).kind === "local"
        ? updateHint(name, scope)
        : "Run `nik add` to re-review the content.",
    ].join("\n"),
  );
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

interface Landing<T> {
  items: T[];
  name: (item: T) => string;
  apply: (item: T) => Promise<LandingResult>;
  onError?: (item: T, error: unknown) => void;
  spinner?: (item: T) => string | null;
  scope: Scope;
  lock: LoadedLockfile | null;
  outro?: (applied: number) => string;
  quiet?: boolean;
}

interface LandingResult {
  // Without it, the skill gets no result line, because the command prints a recap instead.
  success?: string;
  restored?: boolean;
  leftovers?: string[];
}

export const land = async <T>({
  items,
  name,
  apply,
  onError,
  spinner,
  scope,
  lock,
  outro,
  quiet = false,
}: Landing<T>): Promise<number> => {
  let applied = 0;
  let failed = 0;
  for (const item of items) {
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
      applied++;
    } catch (e) {
      if (onError) onError(item, e);
      else logSkillError(name(item), e);
      if (e instanceof PlacementError) {
        for (const leftover of e.leftovers) warnLeftover(name(item), leftover);
      }
      failed++;
    }
  }
  if (failed > 0) markFailed();
  if (lock) await writeLock(lock);
  await hideLinksFromGit(scope);
  if (outro) closeFrame(outro(applied));
  return applied;
};
