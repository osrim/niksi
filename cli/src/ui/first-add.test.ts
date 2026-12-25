import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentId } from "../core/install/agents.ts";
import type { Scope } from "../core/paths.ts";
import { captureEnv } from "../test-env.ts";
import { firstAddHint } from "./first-add.ts";
import type { SkillFiles } from "./flow.ts";
import { render } from "./style.ts";

const tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-first-add-test-")));
const cache = join(tmp, "niksi");
const marker = join(cache, "first-add-hint");
const home = join(tmp, "home");
const project = join(home, "outer", "project");
const cwd = process.cwd();
const restoreEnv = captureEnv("XDG_CACHE_HOME", "HOME", "CLAUDE_HOME");
process.env.XDG_CACHE_HOME = tmp;
process.env.HOME = home;
delete process.env.CLAUDE_HOME;

beforeEach(async () => {
  await rm(cache, { recursive: true, force: true });
  process.chdir(cwd);
  await rm(home, { recursive: true, force: true });
  await mkdir(join(project, ".git"), { recursive: true });
  process.chdir(project);
});

afterAll(async () => {
  process.chdir(cwd);
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const skill = (name: string, ...frontmatter: string[]): SkillFiles => ({
  skill: { name, path: name, selector: name },
  files: [
    {
      path: "SKILL.md",
      mode: "100644",
      content: Buffer.from(["---", ...frontmatter, "---", "body"].join("\n")),
    },
  ],
});

const plain = (name: string, ...more: string[]): SkillFiles =>
  skill(name, `name: ${name}`, "description: Tests things.", ...more);

const hint = async (
  added: SkillFiles[],
  agents: AgentId[] = ["claude"],
  agentFlag: string | undefined = agents.join(","),
  scope: Scope = "project",
): Promise<string | undefined> => {
  const line = await firstAddHint(added, { scope, agents, agentFlag });
  return line === undefined ? undefined : render(line);
};

const TYPED = "Try it: type /alpha in Claude Code, or ask for it by name.";
const ASKED = "Try it: ask your agent to use alpha.";

const copyAt = (...segments: string[]): Promise<unknown> =>
  mkdir(join(home, ...segments, "skills", "alpha"), { recursive: true });

test("only the run that creates the marker gets the line", async () => {
  const lines = await Promise.all(Array.from({ length: 8 }, () => hint([plain("alpha")])));
  expect(lines.filter((line) => line !== undefined)).toEqual([TYPED]);
  expect(await readFile(marker, "utf8")).toBe("");
  expect(await hint([plain("alpha")])).toBeUndefined();
});

const warned = plain("alpha");
warned.skill.warnings = ["alpha: description has 2000 characters. Limit: 1024."];

test.each([
  ["hidden from the user", plain("alpha", "user-invocable: false")],
  ["with an odd user-invocable", plain("alpha", "user-invocable: [true]")],
  ["hidden from the agent", plain("alpha", "disable-model-invocation: true")],
  ["without a description", skill("alpha", "name: alpha")],
  ["without a name", skill("alpha", "description: x")],
  ["without frontmatter", skill("alpha")],
  ["declared under another name", skill("alpha", "name: Alpha", "description: x")],
  ["with a warning about its metadata", warned],
  ["with a name Claude Code never loads", plain("synced")],
  ["with the name of an Anthropic folder", plain("anthropic-skills")],
  ["with the name of the local ship command", plain("ship-local")],
])("a skill %s is passed over for the next one, and alone uses nothing up", async (_, added) => {
  expect(await hint([added])).toBeUndefined();
  expect(await hint([added, plain("bravo")])).toBe(
    "Try it: type /bravo in Claude Code, or ask for it by name.",
  );
});

test("another agent that loads the folder gets the general line", async () => {
  expect(await hint([plain("alpha")], ["universal"], "codex")).toBe(ASKED);
});

test("a name that only Claude Code reserves is fine for another agent", async () => {
  expect(await hint([plain("synced")], ["universal"], "codex")).toBe(
    "Try it: ask your agent to use synced.",
  );
});

test.each(["code-review", "help", "quit", "bashes", "tp", "peers", "extra-usage"])(
  "%s, in the tables of code.claude.com/docs/en/commands, is not one to type",
  async (name) => {
    expect(await hint([plain(name)])).toBe(`Try it: ask your agent to use ${name}.`);
  },
);

test.each(["kilo", "trae", "antigravity"])(
  "%s does not read the global folder, so only a second agent brings the line",
  async (agent) => {
    expect(await hint([plain("alpha")], ["universal"], agent, "global")).toBeUndefined();
    expect(await hint([plain("alpha")], ["universal"], `${agent},codex`, "global")).toBe(ASKED);
  },
);

test.each([
  ["the global folder", [".claude"]],
  ["a folder above the project", ["outer", ".claude"]],
])("a skill of the same name in %s means no line", async (_, segments) => {
  await copyAt(...segments);
  expect(await hint([plain("alpha")])).toBeUndefined();
  expect(await hint([plain("alpha"), plain("bravo")])).toContain("/bravo");
});

test("a skill of the same name counts only in a folder that the agent reads", async () => {
  await copyAt(".kiro");
  await copyAt("outer", "project", ".agents");
  expect(await hint([plain("alpha")], ["universal"], "cursor", "global")).toBeUndefined();
  expect(await hint([plain("alpha")])).toBe(TYPED);
});

test.each([
  ["broken YAML", skill("alpha", "name: [")],
  ["a cycle", plain("alpha", "disable-model-invocation: &cycle [*cycle]")],
  ["no SKILL.md", { ...plain("alpha"), files: [] }],
])("%s gives no line, and a later add still shows it", async (_, broken) => {
  expect(await hint([broken])).toBeUndefined();
  expect(await hint([plain("alpha")])).toBe(TYPED);
});

test("no new skill or no agent gives no line, and a later add still shows it", async () => {
  expect(await hint([])).toBeUndefined();
  expect(await hint([plain("alpha")], [])).toBeUndefined();
  expect(await hint([plain("alpha")])).toBe(TYPED);
});

test("no line when the marker cannot be created", async () => {
  await mkdir(cache);
  await symlink(join(tmp, "missing"), marker);
  expect(await hint([plain("alpha")])).toBeUndefined();
  expect((await lstat(marker)).isSymbolicLink()).toBe(true);

  await rm(marker);
  await chmod(cache, 0o555);
  expect(await hint([plain("alpha")])).toBeUndefined();

  await rm(cache, { recursive: true });
  await writeFile(cache, "a file where the directory belongs");
  expect(await hint([plain("alpha")])).toBeUndefined();
});
