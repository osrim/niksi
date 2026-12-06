import * as p from "@clack/prompts";
import type { AgentId } from "../core/install/agents.ts";
import type { Scope } from "../core/paths.ts";
import { loadLock, splitDisabled, type LoadedLockfile } from "../core/install/lockfile.ts";
import { policyViolations } from "../core/policy.ts";
import { readProjectConfig } from "../core/project-config.ts";
import {
  installedSkills,
  modifiedSkills,
  skillInPlace,
  type InstalledSkill,
} from "../core/install/destination.ts";
import type { SkillOutcome } from "../core/run-report.ts";
import { shortId } from "../core/source/revision.ts";
import { resolveScope, type ScopeOptions } from "../core/install/scope.ts";
import { land, reportRestoreError, restoreErrorText, restoreSkill } from "../ui/flow.ts";
import type { CommandHelp } from "../ui/help.ts";
import {
  fail,
  intro,
  isInteractive,
  markFailed,
  outro,
  unwrap,
  noteInFrame,
} from "../ui/prompt.ts";
import { printRecap } from "../ui/recap.ts";
import { refuseViolations, reportDisabled, reportModified } from "../ui/status.ts";
import { skillName, tildify } from "../ui/style.ts";
import { checkAgentFlag, restoreAgents, warnLinkCollisions } from "../ui/destination.ts";
import { plural } from "../core/plural.ts";
import { log } from "../ui/log.ts";

export const help: CommandHelp = {
  description: "Restore every skill in niksi-lock.json. Modified files need confirmation.",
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
  if (skills.length === 0) {
    if (disabledNames.length === 0) log.info(emptyLockMessage(loaded, scope));
    outro("Nothing to install.");
    return;
  }
  const agents = await restoreAgents(skills, options, scope);
  warnLinkCollisions(skills, scope, agents);

  const modified = await modifiedSkills(skills, scope);
  let restore = false;
  if (modified.size > 0) {
    reportModified([...modified], "Restoring discards those edits and cannot be undone.");
    restore = await confirmOptional(
      `Restore ${plural(modified.size, "modified skill")} from the source?`,
      options.yes,
    );
  }
  const kept = restore ? [] : skills.filter(({ name }) => modified.has(name));
  const outcomes: SkillOutcome[] = kept.map(({ name }) => ({ kind: "kept", name }));
  outcomes.push(
    ...(await installSkills(
      skills.filter((skill) => !kept.includes(skill)),
      scope,
      agents,
    )),
  );
  if (kept.length > 0) markFailed();
  printRecap({
    verb: "Installed",
    scope,
    skills: outcomes,
    lockfileChanged: false,
    fold: "counts",
  });
};

const installSkills = async (
  skills: InstalledSkill[],
  scope: Scope,
  agents: AgentId[],
): Promise<SkillOutcome[]> => {
  const outcomes: SkillOutcome[] = [];
  await land({
    items: skills,
    name: ({ name }) => name,
    apply: async (entry) => {
      const alreadyPresent = await skillInPlace(entry, scope, agents);
      const applied = await restoreSkill(entry, scope, agents);
      outcomes.push({
        kind: "landed",
        name: entry.name,
        label: shortId(entry),
        findings: [],
        alreadyPresent,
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
    spinner: (entry) => `Installing ${skillName(entry.name)}`,
    scope,
    lock: null,
  });
  return outcomes;
};

const lockRemedy = (scope: Scope): string =>
  scope === "project"
    ? "Commit niksi-lock.json, or run `nik add` to create it."
    : "Run `nik add -g` to create it.";

const emptyLockMessage = ({ file, exists }: LoadedLockfile, scope: Scope): string =>
  exists
    ? `${scope} lockfile is empty. Run \`nik add\`.`
    : `No lockfile at ${tildify(file)}.\n${lockRemedy(scope)}`;

const readInstallLock = async (scope: Scope, frozen = false): Promise<LoadedLockfile> => {
  const loaded = await loadLock(scope);
  if (loaded.exists || !frozen) return loaded;
  return fail(`No lockfile at ${tildify(loaded.file)}. Nothing installed.\n${lockRemedy(scope)}`);
};

const confirmOptional = async (message: string, yes?: boolean): Promise<boolean> => {
  if (yes) return true;
  if (!isInteractive()) return false;
  return unwrap(await p.confirm({ message, initialValue: false }));
};
