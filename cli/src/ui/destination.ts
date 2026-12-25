import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  SKILLS_DIRS,
  agentDisplay,
  agentsInUse,
  ancestorSkillsDirs,
  defaultAgents,
  detectAgents,
  loadedScope,
  overlapNotes,
  parseAgentFlag,
  shortSkillsDir,
  skillsDir,
  unreadWarnings,
  type AgentId,
  type DetectedAgent,
} from "../core/install/agents.ts";
import { readConfig, remember } from "../core/config.ts";
import type { InstalledSkill } from "../core/install/destination.ts";
import { syncExcludes } from "../core/install/exclude.ts";
import { leftOutSkills } from "../core/install/left-out.ts";
import { assertSkillsDirSafe } from "../core/install/link.ts";
import { placementOf } from "../core/install/lockfile.ts";
import { projectRoot, type Scope } from "../core/paths.ts";
import { otherScope, resolveScope, type ScopeOptions } from "../core/install/scope.ts";
import { usageError } from "../core/usage.ts";
import { askMultiselect, askSelect, fail, isInteractive, unwrap } from "./prompt.ts";
import { logInfo, logWarn } from "./report.ts";
import {
  block,
  dim,
  holdsControl,
  joinText,
  pad,
  safe,
  skillName,
  tildify,
  widthOf,
  wrapItems,
  type SafeText,
} from "./style.ts";
import { plural } from "../core/plural.ts";
import { groupPicker } from "./group-picker.ts";
import { log } from "./log.ts";

interface AgentSelection {
  agent?: string | string[];
  yes?: boolean;
}

const scopeNotice = (scope: Scope): string =>
  scope === "global"
    ? "Using global scope. Use -p for project."
    : "Using project scope. Use -g for global.";

type ScopeChoice = ScopeOptions & { yes?: boolean };

const asksScope = (options: ScopeChoice): boolean => !options.yes && isInteractive();

const preferredScope = async (): Promise<Scope> => (await readConfig()).scope ?? "project";

// The scope `chooseScope` takes without asking, so its files can be checked before the frame opens.
export const unaskedScope = (options: ScopeChoice): Promise<Scope | undefined> => {
  const resolved = resolveScope(options, () => undefined);
  if (resolved) return Promise.resolve(resolved);
  return asksScope(options) ? Promise.resolve(undefined) : preferredScope();
};

export const chooseScope = async (options: ScopeChoice, message = "Add where?"): Promise<Scope> => {
  const preferred = await preferredScope();
  const resolved = resolveScope(options, logInfo);
  if (resolved) {
    if (options.global || options.project) await remember({ scope: resolved });
    return resolved;
  }
  if (!asksScope(options)) {
    log.info(scopeNotice(preferred));
    return preferred;
  }
  const picked = await askSelect<Scope>({
    message,
    options: [
      { value: "project", label: "this project", hint: tildify(projectRoot()) },
      { value: "global", label: "global", hint: "every project on this machine" },
    ],
    initialValue: preferred,
  });
  await remember({ scope: picked });
  return picked;
};

export type Mode = "link" | "copy";

const VERBS = {
  link: {
    imperative: "Link",
    gerund: "Linking",
    explainer: undefined,
  },
  copy: {
    imperative: "Copy",
    gerund: "Copying",
    explainer: `Copies are real directories. The lockfile records their agents.`,
  },
} as const;

export interface AgentRow {
  value: AgentId;
  label: SafeText;
}

export type AgentPicker =
  | { kind: "flat"; rows: AgentRow[] }
  | { kind: "grouped"; groups: { Detected: AgentRow[]; Other: AgentRow[] } };

const MAX_NAMES = 3;

const agentNames = (agents: DetectedAgent[]): string => {
  const names = agents.map((agent) => agent.display);
  const shown = names.slice(0, MAX_NAMES).join(", ");
  return names.length > MAX_NAMES ? `${shown} +${names.length - MAX_NAMES}` : shown;
};

const readerNames = (id: AgentId, detected: DetectedAgent[]): string =>
  agentNames(detected.filter((agent) => agent.reads.includes(id)));

export const agentRows = (
  scope: Scope,
  detected: DetectedAgent[],
  preselected: AgentId[],
): AgentPicker => {
  const paths = SKILLS_DIRS.map((dir) => shortSkillsDir(scope, dir.id));
  const nameWidth = Math.max(...SKILLS_DIRS.map((dir) => widthOf(dir.display)));
  const pathWidth = Math.max(...paths.map(widthOf));
  const rows = SKILLS_DIRS.map((dir, index) => {
    const cells = [pad(dir.display, nameWidth), pad(paths[index]!, pathWidth)];
    cells.push(dim(readerNames(dir.id, detected)));
    return { value: dir.id, label: joinText(cells, "  ").trimEnd() };
  });
  if (detected.length === 0) return { kind: "flat", rows };
  const isRead = (row: AgentRow): boolean =>
    detected.some((agent) => agent.reads.includes(row.value));
  const isPreselected = (row: AgentRow): boolean => preselected.includes(row.value);
  return {
    kind: "grouped",
    groups: {
      Detected: [
        ...rows.filter(isPreselected),
        ...rows.filter((row) => isRead(row) && !isPreselected(row)),
      ],
      Other: rows.filter((row) => !isRead(row) && !isPreselected(row)),
    },
  };
};

export const preferredAgents = (
  scope: Scope,
  remembered: AgentId[] | undefined,
  detected: DetectedAgent[],
): AgentId[] => remembered ?? defaultAgents(scope, detected);

const NO_AGENT = "No agent detected. Using claude. Pass --agent to choose.";

const AGENT_IGNORED = "Ignoring --agent. Every skill to restore records its destination.";

export const checkAgentFlag = (value: string | string[] | undefined): AgentId[] | null => {
  try {
    return parseAgentFlag(value);
  } catch (e) {
    throw usageError((e as Error).message);
  }
};

export const chooseAgents = async (
  options: AgentSelection,
  scope: Scope,
  mode: Mode = "link",
): Promise<AgentId[]> => {
  const { imperative, gerund, explainer } = VERBS[mode];
  const explicit = checkAgentFlag(options.agent);
  const detected = detectAgents(scope);
  if (explicit) {
    for (const warning of unreadWarnings(options.agent, scope)) logWarn(warning);
    await remember({ agents: explicit });
    return noteOverlap(explicit, scope, detected);
  }

  const remembered = (await readConfig()).agents;

  if (options.yes || !isInteractive()) {
    const preferred = preferredAgents(scope, remembered, detected);
    if (!remembered && detected.length === 0) logInfo(NO_AGENT);
    log.info(`${gerund} to ${preferred.join(", ")}.`);
    return noteOverlap(preferred, scope, detected);
  }

  const preferred = preferredAgents(scope, remembered, detected);
  if (explainer) log.info(explainer);
  const picker = agentRows(scope, detected, preferred);
  const message = `${imperative} to which agents?`;
  const picked =
    picker.kind === "flat"
      ? await askMultiselect<AgentId>({
          message,
          options: picker.rows,
          initialValues: preferred,
          required: true,
        })
      : unwrap(
          await groupPicker<AgentId>({
            message,
            groups: picker.groups,
            noun: "agent",
            echo: (agents) => agents.map(agentDisplay).join(", "),
            initialValues: preferred,
            required: true,
            selectableGroups: false,
            maxItems: 10,
          }),
        );
  await remember({ agents: picked });
  return noteOverlap(picked, scope, detected);
};

const noteOverlap = (agents: AgentId[], scope: Scope, detected: DetectedAgent[]): AgentId[] => {
  for (const note of overlapNotes(agents, scope, detected)) logInfo(note);
  return agents;
};

// Exits 1 before any write when a skills directory resolves into a place niksi must not write.
export const refuseUnsafeSkillsDirs = async (
  scope: Scope,
  agents: Iterable<AgentId>,
): Promise<void> => {
  for (const agent of agents) {
    await assertSkillsDirSafe(scope, agent).catch((e: Error) => fail(e.message));
  }
};

export const ancestorCollisions = (names: string[]): SafeText[] => {
  const dirs = ancestorSkillsDirs();
  return names.flatMap((name) =>
    dirs
      .filter((dir) => existsSync(join(dir, name)))
      .map((dir) => safe`${skillName(name)} is also at ${tildify(dir)}. opencode loads both.`),
  );
};

export const shadowNote = (scope: Scope, agent: AgentId): string => {
  const loads = loadedScope(agent);
  if (loads === null) return "which one loads is up to the agent.";
  return loads === scope
    ? `${agentDisplay(agent)} loads this one and ignores that one.`
    : `${agentDisplay(agent)} loads that one and ignores this install.`;
};

export const scopeCollisions = (names: string[], scope: Scope, agents: AgentId[]): SafeText[] => {
  const other = otherScope(scope);
  return agents.flatMap((agent) => {
    const dir = skillsDir(other, agent);
    if (dir === skillsDir(scope, agent)) return [];
    return names
      .filter((name) => existsSync(join(dir, name)))
      .map(
        (name) => safe`${skillName(name)} is also at ${tildify(dir)}. ${shadowNote(scope, agent)}`,
      );
  });
};

const recordedLinkAgents = (skill: InstalledSkill): AgentId[] | null => {
  const placement = placementOf(skill);
  return placement.kind === "link" ? placement.agents : null;
};

export const needsAgents = (skills: InstalledSkill[]): boolean =>
  skills.some((skill) => recordedLinkAgents(skill)?.length === 0);

export const restoreAgents = async (
  skills: InstalledSkill[],
  options: AgentSelection,
  scope: Scope,
): Promise<AgentId[]> => {
  if (!needsAgents(skills)) {
    if (options.agent !== undefined) logInfo(AGENT_IGNORED);
    return [];
  }
  const agents = await chooseAgents(options, scope);
  await refuseUnsafeSkillsDirs(scope, agents);
  return agents;
};

// Names the agent this person uses when none of the restored skills reach it.
export const noteLeftOutAgents = async (
  restored: InstalledSkill[],
  options: AgentSelection,
  scope: Scope,
): Promise<void> => {
  if (process.env.CI) return;
  const chosen = checkAgentFlag(options.agent) ?? (await readConfig()).agents;
  const inUse = agentsInUse(scope, chosen);
  const groups = leftOutSkills(restored, scope, inUse, chosen).filter(
    ({ command }) => !holdsControl(command),
  );
  if (groups.length === 0) return;
  const agents = agentNames(inUse);
  const names = groups.flatMap((group) => group.names).toSorted();
  const lock = scope === "project" ? "niksi-lock.json for your whole team" : "your global lockfile";
  log.info([
    wrapItems(`${agents} can't use ${plural(names.length, "skill")}:`, names.map(skillName)),
    `To add ${agents}, which changes ${lock}, run:`,
    ...groups.map(({ command }) => safe`  ${dim(command)}`),
  ]);
};

export const warnLinkCollisions = (
  skills: InstalledSkill[],
  scope: Scope,
  chosen: AgentId[],
): void => {
  for (const skill of skills) {
    const recorded = recordedLinkAgents(skill);
    if (recorded === null) continue;
    const agents = recorded.length > 0 ? recorded : chosen;
    for (const collision of scopeCollisions([skill.name], scope, agents)) logWarn(collision);
  }
};

export const excludeChange = (previous: string[], patterns: string[]): string | null => {
  const hid = patterns.filter((pattern) => !previous.includes(pattern)).length;
  const unhid = previous.filter((pattern) => !patterns.includes(pattern)).length;
  const parts = [
    ...(hid > 0 ? [`hid ${plural(hid, "new link")}`] : []),
    ...(unhid > 0 ? [`stopped hiding ${plural(unhid, "removed link")}`] : []),
  ];
  if (parts.length === 0) return null;
  const sentence = parts.join(" and ");
  return `${sentence[0]!.toUpperCase()}${sentence.slice(1)} from Git (.git/info/exclude).`;
};

export const hideLinksFromGit = async (scope: Scope, { announce = true } = {}): Promise<void> => {
  if (scope !== "project") return;
  const sync = await syncExcludes().catch((e: Error) => {
    logWarn(safe`could not update .git/info/exclude: ${block(e.message)}`);
    return null;
  });
  if (!sync?.changed || !announce) return;
  const change = excludeChange(sync.previous, sync.patterns);
  if (change !== null) log.info(change);
};
