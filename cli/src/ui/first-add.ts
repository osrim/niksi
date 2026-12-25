import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { claimAddHint } from "../core/config.ts";
import { agentToTry, skillsDir, type AgentId, type AgentToTry } from "../core/install/agents.ts";
import type { Scope } from "../core/paths.ts";
import { asText, parseFrontmatter } from "../core/skill/frontmatter.ts";
import { isValidSkillName } from "../core/skill/name.ts";
import { safe, type SafeText } from "./style.ts";

interface AddedTo {
  scope: Scope;
  agents: AgentId[];
  agentFlag: string | string[] | undefined;
}

const readFrontmatter = async (dir: string): Promise<Record<string, unknown> | undefined> => {
  try {
    return parseFrontmatter(await readFile(join(dir, "SKILL.md"), "utf8"));
  } catch {
    return undefined;
  }
};

const describeCall = (
  name: string,
  frontmatter: Record<string, unknown>,
  { display, sigil }: AgentToTry,
): SafeText | undefined => {
  const typed =
    sigil !== undefined &&
    // Some agents call a skill by its directory and some by its declared name.
    frontmatter["name"] === name &&
    isValidSkillName(name) &&
    asText(frontmatter["user-invocable"]) !== "false" &&
    asText(frontmatter["disable-slash-command"]) !== "true";
  const asked = asText(frontmatter["disable-model-invocation"]) !== "true";
  if (typed) {
    return safe`Try it: type ${sigil}${name} in ${display}${asked ? ", or ask for it by name" : ""}.`;
  }
  return asked ? safe`Try it: ask your agent to use ${name}.` : undefined;
};

// The line that says how to call one of the added skills, on the first add of this machine.
export const firstAddHint = async (
  names: string[],
  { scope, agents, agentFlag }: AddedTo,
): Promise<SafeText | undefined> => {
  const agent = agentToTry(agents, scope, agentFlag);
  if (agent === undefined) return undefined;
  for (const name of names) {
    const frontmatter = await readFrontmatter(join(skillsDir(scope, agents[0]!), name));
    const hint = frontmatter && describeCall(name, frontmatter, agent);
    if (hint) return (await claimAddHint()) ? hint : undefined;
  }
  return undefined;
};
