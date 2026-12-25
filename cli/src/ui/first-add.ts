import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AgentId } from "../core/install/agents.ts";
import { cacheDir } from "../core/paths.ts";
import type { SkillFile } from "../core/skill/files.ts";
import { parseFrontmatter } from "../core/skill/frontmatter.ts";
import { isValidSkillName } from "../core/skill/name.ts";
import { safe, type SafeText } from "./style.ts";

export interface NewSkill {
  name: string;
  files: SkillFile[];
}

// The commands, bundled skills, and aliases in https://code.claude.com/docs/en/commands, and the
// names that https://code.claude.com/docs/en/skills reserves.
const CLAUDE_CODE_NAMES = new Set(
  `
  access add-dir advisor agents allowed-tools android anthropic-skills app artifact-capabilities
  artifact-diagramming artifacts auto-mode-setup autocompact autofix-pr background batch bg
  big-bets branch btw buddy bug cd changelog checkpoint checkup chrome claude-api claude-approvals
  claude-in-chrome clear code-review color compact config context continue copy cost dataviz debug
  deep-research design design-login design-sync desktop diff doctor effort eval-builder exit
  export fast feedback fewer-permission-prompts focus fork goal heapdump help hooks ide import
  init insights install-github-app install-slack-app ios keybindings list-agents login logout loop
  mcp memory mobile model motion new notifications output-style passes permissions plan plugin
  plugin-authoring powerup pr-comments privacy-settings proactive project quit radio
  rate-limit-options rc recap release-notes reload-plugins reload-skills remote-control remote-env
  rename reset restart resume review rewind routines run run-skill-generator sandbox schedule
  scroll-speed security-review settings setup-bedrock setup-vertex share ship simplify
  skill-doctor skills slides stats status statusline steward stickers stop subtask synced tags
  tasks team-onboarding teleport terminal-setup theme tui ultraplan ultrareview undo update
  update-config upgrade usage usage-credits verify vim voice web-setup whiteboard
  workflow-authoring workflows
  `
    .trim()
    .split(/\s+/u),
);

const isText = (value: unknown): boolean => typeof value === "string" && value !== "";
const isOneOf = (value: unknown, ...allowed: unknown[]): boolean => allowed.includes(value);

const describeCall = ({ name, files }: NewSkill, agents: AgentId[]): SafeText | undefined => {
  const text = files.find(({ path }) => path === "SKILL.md")!.content.toString("utf8");
  const frontmatter = parseFrontmatter(text);
  if (!isOneOf(frontmatter["disable-model-invocation"], undefined, false, "false")) {
    return undefined;
  }
  const typed =
    agents.includes("claude") &&
    isValidSkillName(name) &&
    !CLAUDE_CODE_NAMES.has(name) &&
    frontmatter["name"] === name &&
    isText(frontmatter["description"]) &&
    isOneOf(frontmatter["user-invocable"], undefined, true, "true");
  return typed
    ? safe`Try it: type /${name} in Claude Code, or ask for it by name.`
    : safe`Try it: ask your agent to use ${name}.`;
};

// How to use one of the skills that the first add on this machine put in place. The run that
// creates the marker file shows the line. Any error means no line.
export const firstAddHint = async (
  skills: NewSkill[],
  agents: AgentId[],
): Promise<SafeText | undefined> => {
  try {
    const marker = join(cacheDir(), "first-add-hint");
    if (agents.length === 0 || skills.length === 0 || existsSync(marker)) return undefined;
    for (const skill of skills) {
      const hint = describeCall(skill, agents);
      if (hint === undefined) continue;
      await mkdir(cacheDir(), { recursive: true });
      await writeFile(marker, "", { flag: "wx" });
      return hint;
    }
  } catch {}
  return undefined;
};
