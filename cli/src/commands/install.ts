import type { AgentId } from "../core/install/agents.ts";
import type { Scope } from "../core/paths.ts";
import { readRecord, type RecordedSkill } from "../core/install/install-record.ts";
import { removeLeftovers, type Leftover } from "../core/install/leftovers.ts";
import {
  loadLock,
  splitDisabled,
  type LoadedLockfile,
  type Lockfile,
} from "../core/install/lockfile.ts";
import { policyViolations } from "../core/policy.ts";
import { readProjectConfig } from "../core/project-config.ts";
import {
  editedSkills,
  installedSkills,
  skillInPlace,
  type InstalledSkill,
} from "../core/install/destination.ts";
import type { SkillOutcome } from "../core/run-report.ts";
import { revisionLabel, shortId } from "../core/source/revision.ts";
import { resolveScope, type ScopeOptions } from "../core/install/scope.ts";
import { land, reportRestoreError, restoreErrorText, restoreSkill } from "../ui/flow.ts";
import type { CommandHelp } from "../ui/help.ts";
import { askConfirm, fail, intro, isInteractive, noteInFrame } from "../ui/prompt.ts";
import { finishRun } from "../ui/recap.ts";
import { logSkillError } from "../ui/report.ts";
import { refuseViolations, reportDisabled, reportModified } from "../ui/status.ts";
import { safe, skillName, tildify, type SafeText } from "../ui/style.ts";
import {
  checkAgentFlag,
  hideLinksFromGit,
  noteLeftOutAgents,
  restoreAgents,
  warnLinkCollisions,
} from "../ui/destination.ts";
import { plural } from "../core/plural.ts";
import { log } from "../ui/log.ts";

export const help: CommandHelp = {
  description:
    "Restore every skill in niksi-lock.json, and remove linked skills it no longer has. Files you edited stay unless you confirm.",
  examples: [
    "$ nik install",
    "$ nik i -g",
    "$ nik install --agent opencode -y",
    "$ nik install --frozen-lockfile",
  ],
};

interface InstallOptions extends ScopeOptions {
  yes?: boolean;
  agent?: string | string[];
  frozenLockfile?: boolean;
}

export const run = async (options: InstallOptions): Promise<void> => {
  checkAgentFlag(options.agent);
  const scope = resolveScope(options, noteInFrame) ?? "project";
  const { policy } = await readProjectConfig(scope);
  const loaded = await readInstallLock(scope, options.frozenLockfile);
  const { enabled, disabled } = splitDisabled(loaded.lock);
  intro("nik install");
  const skills = installedSkills(enabled);
  refuseViolations(policyViolations(policy, skills), "Nothing installed.");
  const disabledNames = Object.keys(disabled.skills).toSorted();
  reportDisabled(disabledNames, scope);
  if (skills.length === 0 && disabledNames.length === 0) log.info(emptyLockMessage(loaded, scope));
  const agents = skills.length === 0 ? [] : await restoreAgents(skills, options, scope);
  warnLinkCollisions(skills, scope, agents);

  const edited = await editedSkills(skills, scope);
  const discardEdits = edited.size > 0 && (await askToDiscard(edited, options.yes));
  // Without a lockfile there is nothing to compare with, so nothing counts as dropped.
  const leftovers = loaded.exists ? await cleanUp(scope, loaded.lock) : [];
  const outcomes: SkillOutcome[] = failedLeftovers(leftovers);
  if (!discardEdits) outcomes.push(...[...edited].map((name) => ({ kind: "kept" as const, name })));
  if (skills.length > 0) {
    const landing = discardEdits ? skills : skills.filter(({ name }) => !edited.has(name));
    outcomes.push(...(await installSkills(landing, scope, agents, edited)));
  }
  const landed = new Set(outcomes.filter(({ kind }) => kind === "landed").map(({ name }) => name));
  await noteLeftOutAgents(
    skills.filter(({ name }) => landed.has(name)),
    options,
    scope,
  );
  finishRun(
    {
      verb: "Installed",
      scope,
      skills: outcomes,
      lockfileChanged: false,
      fold: "counts",
      leftovers,
    },
    "Nothing to install.",
  );
};

const askToDiscard = (edited: Set<string>, yes: boolean | undefined): Promise<boolean> => {
  reportModified([...edited], "Restoring discards those edits and cannot be undone.");
  return confirmOptional(`Restore ${plural(edited.size, "modified skill")} from the source?`, yes);
};

// The recap names each removed skill, so the exclude line does not count its links again.
const cleanUp = async (scope: Scope, lock: Lockfile): Promise<Leftover[]> => {
  const leftovers = await removeLeftovers(scope, lock);
  if (leftovers.length > 0) await hideLinksFromGit(scope, { announce: false });
  return leftovers;
};

const failedLeftovers = (leftovers: Leftover[]): SkillOutcome[] =>
  leftovers.flatMap((leftover) => {
    if (leftover.kind !== "failed") return [];
    logSkillError(leftover.name, leftover.error);
    return [{ kind: "failed", name: leftover.name, error: (leftover.error as Error).message }];
  });

const installSkills = async (
  skills: InstalledSkill[],
  scope: Scope,
  agents: AgentId[],
  // The user agreed to lose the edits of these skills, and of no other.
  edited: Set<string>,
): Promise<SkillOutcome[]> => {
  const outcomes: SkillOutcome[] = [];
  const record = await readRecord(scope);
  await land({
    items: skills,
    name: ({ name }) => name,
    apply: async (entry) => {
      const alreadyPresent = await skillInPlace(entry, scope, agents);
      const discardEdits = edited.has(entry.name);
      const applied = await restoreSkill(entry, scope, agents, { discardEdits });
      outcomes.push({
        kind: "landed",
        name: entry.name,
        label: shortId(entry),
        findings: [],
        alreadyPresent,
        ...(alreadyPresent ? {} : movedRange(record[entry.name], entry)),
      });
      return applied;
    },
    onError: (entry, error) => {
      reportRestoreError(entry, scope, error);
      outcomes.push({
        kind: "failed",
        name: entry.name,
        error: restoreErrorText(entry, scope, error),
      });
    },
    spinner: (entry) => safe`Installing ${skillName(entry.name)}`,
    scope,
    lock: null,
  });
  return outcomes;
};

const movedRange = (
  before: RecordedSkill | undefined,
  entry: InstalledSkill,
): { range?: string } => {
  const to = revisionLabel(entry);
  if (!before?.label || !to || before.label === to) return {};
  return { range: `${before.label} → ${to}` };
};

const lockRemedy = (scope: Scope): string =>
  scope === "project"
    ? "Commit niksi-lock.json, or run `nik add` to create it."
    : "Run `nik add -g` to create it.";

const emptyLockMessage = ({ file, exists }: LoadedLockfile, scope: Scope): SafeText =>
  exists
    ? safe`${scope} lockfile is empty. Run \`nik add\`.`
    : safe`No lockfile at ${tildify(file)}.\n${lockRemedy(scope)}`;

const readInstallLock = async (scope: Scope, frozen = false): Promise<LoadedLockfile> => {
  const loaded = await loadLock(scope);
  if (loaded.exists || !frozen) return loaded;
  return fail(
    safe`No lockfile at ${tildify(loaded.file)}. Nothing installed.\n${lockRemedy(scope)}`,
  );
};

const confirmOptional = (message: string, yes?: boolean): Promise<boolean> => {
  if (yes) return Promise.resolve(true);
  if (!isInteractive()) return Promise.resolve(false);
  return askConfirm({ message, initialValue: false });
};
