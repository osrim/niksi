import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  ancestorSkillsDirs,
  readersOf,
  skillsDir,
  type AgentId,
  type Reader,
} from "../core/install/agents.ts";
import { cacheDir, type Scope } from "../core/paths.ts";
import { parseFrontmatter } from "../core/skill/frontmatter.ts";
import type { SkillFiles } from "./flow.ts";
import { safe, type SafeText } from "./style.ts";

interface AddedTo {
  scope: Scope;
  agents: AgentId[];
  agentFlag: string | string[] | undefined;
}

const CLAUDE_CODE_COMMANDS = new Set(
  `
  access add-dir advisor agents allowed-tools android app artifact-capabilities
  artifact-diagramming artifacts auto-mode-setup autocompact autofix-pr background bashes batch bg
  big-bets branch btw buddy bug cd changelog checkpoint checkup chrome claude-api claude-approvals
  claude-in-chrome clear code-review color compact config context continue copy cost dataviz debug
  deep-research design design-login design-sync desktop diff doctor effort eval-builder exit
  export extra-usage fast feedback fewer-permission-prompts focus fork goal heapdump help hooks
  ide import init insights install-github-app install-slack-app ios keybindings list-agents login
  logout loop mcp memory mobile model motion new notifications output-style passes peers
  permissions plan plugin plugin-authoring powerup pr-comments privacy-settings proactive project
  quit radio rate-limit-options rc recap release-notes reload-plugins reload-skills remote-control
  remote-env rename reset restart resume review rewind routines run run-skill-generator sandbox
  schedule scroll-speed security-review settings setup-bedrock setup-vertex share ship simplify
  skill-doctor skills slides stats status statusline steward stickers stop subtask tags tasks
  team-onboarding teleport terminal-setup theme tp tui ultraplan ultrareview undo update
  update-config upgrade usage usage-credits verify vim voice web-setup whiteboard
  workflow-authoring workflows
  `
    .trim()
    .split(/\s+/u),
);

const CLAUDE_CODE_NEVER_LOADS = ["anthropic-skills", "ship-local", "synced"];

const isOneOf = (value: unknown, ...allowed: unknown[]): boolean => allowed.includes(value);

const hasOtherCopy = (name: string, reader: Reader, { scope, agents }: AddedTo): boolean => {
  const written = agents.map((id) => skillsDir(scope, id));
  const read = (["project", "global"] as const).flatMap((from) =>
    reader.reads[from].map((id) => skillsDir(from, id)),
  );
  return [...read, ...(scope === "project" ? ancestorSkillsDirs() : [])].some(
    (dir) => !written.includes(dir) && existsSync(join(dir, name)),
  );
};

const qualifies = ({ skill, files }: SkillFiles, reader: Reader, to: AddedTo): boolean => {
  const manifest = files.find(({ path }) => path === "SKILL.md")!;
  const frontmatter = parseFrontmatter(manifest.content.toString("utf8"));
  return (
    skill.warnings === undefined &&
    frontmatter["name"] === skill.name &&
    typeof frontmatter["description"] === "string" &&
    frontmatter["description"] !== "" &&
    isOneOf(frontmatter["user-invocable"], undefined, true, "true") &&
    isOneOf(frontmatter["disable-model-invocation"], undefined, false, "false") &&
    !(reader.name === "claude" && CLAUDE_CODE_NEVER_LOADS.includes(skill.name)) &&
    !hasOtherCopy(skill.name, reader, to)
  );
};

// How to use the first added skill that an agent loads for certain. The run that creates the marker
// file shows the line. Any error means no line.
export const firstAddHint = async (
  added: SkillFiles[],
  to: AddedTo,
): Promise<SafeText | undefined> => {
  try {
    const marker = join(cacheDir(), "first-add-hint");
    if (added.length === 0 || existsSync(marker)) return undefined;
    const readers = readersOf(to.agents, to.scope, to.agentFlag);
    for (const item of added) {
      const reader = readers.find((candidate) => qualifies(item, candidate, to));
      if (reader === undefined) continue;
      await mkdir(cacheDir(), { recursive: true });
      await writeFile(marker, "", { flag: "wx" });
      const { name } = item.skill;
      return reader.name === "claude" && !CLAUDE_CODE_COMMANDS.has(name)
        ? safe`Try it: type /${name} in Claude Code, or ask for it by name.`
        : safe`Try it: ask your agent to use ${name}.`;
    }
  } catch {}
  return undefined;
};
