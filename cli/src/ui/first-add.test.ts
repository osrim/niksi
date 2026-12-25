import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configPath } from "../core/config.ts";
import type { AgentId } from "../core/install/agents.ts";
import { captureEnv } from "../test-env.ts";
import { firstAddHint } from "./first-add.ts";
import { render } from "./style.ts";

let tmp: string;
const restoreEnv = captureEnv(
  "HOME",
  "NIKSI_HOME",
  "CLAUDE_HOME",
  "CODEX_HOME",
  "XDG_CONFIG_HOME",
  "PATH",
);

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-first-add-test-")));
  process.env.HOME = tmp;
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  process.env.XDG_CONFIG_HOME = join(tmp, "no-xdg");
  process.env.PATH = join(tmp, "empty-bin");
  delete process.env.CLAUDE_HOME;
  delete process.env.CODEX_HOME;
});

beforeEach(async () => {
  await rm(configPath(), { force: true });
  await rm(join(tmp, ".claude"), { recursive: true, force: true });
  await rm(join(tmp, ".agents"), { recursive: true, force: true });
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const install = async (name: string, ...frontmatter: string[]): Promise<void> => {
  for (const root of [".claude", ".agents"]) {
    const dir = join(tmp, root, "skills", name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), ["---", ...frontmatter, "---", "body"].join("\n"));
  }
};

const hint = async (
  names: string[],
  agents: AgentId[] = ["claude"],
  agentFlag?: string,
): Promise<string | undefined> => {
  const line = await firstAddHint(names, { scope: "global", agents, agentFlag });
  return line === undefined ? undefined : render(line);
};

test("the first add says how to call the skill, and the second says nothing", async () => {
  await install("code-review", "name: code-review");
  expect(await hint(["code-review"])).toBe(
    "Try it: type /code-review in Claude Code, or ask for it by name.",
  );
  expect(await hint(["code-review"])).toBeUndefined();
});

test("the line uses the way the agent calls a skill", async () => {
  await install("code-review", "name: code-review");
  expect(await hint(["code-review"], ["universal"], "codex")).toBe(
    "Try it: type $code-review in Codex, or ask for it by name.",
  );
});

test("an agent with no documented call gets words that hold for every agent", async () => {
  await install("code-review", "name: code-review");
  expect(await hint(["code-review"], ["universal"], "gemini")).toBe(
    "Try it: ask your agent to use code-review.",
  );
});

test.each([
  ["hidden from the menu", ["name: demo", "user-invocable: false"]],
  ["hidden from the slash commands", ["name: demo", "disable-slash-command: true"]],
  ["under another name than its directory", ["name: Demo"]],
  ["without a name", ["description: x"]],
])("a skill %s is one to ask for", async (_, frontmatter) => {
  await install("demo", ...frontmatter);
  expect(await hint(["demo"])).toBe("Try it: ask your agent to use demo.");
});

test("a skill the agent may not start on its own is one to type", async () => {
  await install("deploy", "name: deploy", "disable-model-invocation: true");
  expect(await hint(["deploy"])).toBe("Try it: type /deploy in Claude Code.");
});

test("the line names the first skill a person can use, and waits for one when there is none", async () => {
  await install(
    "neither",
    "name: neither",
    "user-invocable: false",
    "disable-model-invocation: true",
  );
  await install("broken", "name: [");
  expect(await hint(["neither", "broken", "gone"])).toBeUndefined();
  await install("zulu", "name: zulu");
  expect(await hint(["neither", "broken", "gone", "zulu"])).toBe(
    "Try it: type /zulu in Claude Code, or ask for it by name.",
  );
});

test("a path copy and a run that added nothing say nothing", async () => {
  await install("demo", "name: demo");
  expect(await hint(["demo"], [])).toBeUndefined();
  expect(await hint([])).toBeUndefined();
  expect(await hint(["demo"])).toStartWith("Try it: ");
});
