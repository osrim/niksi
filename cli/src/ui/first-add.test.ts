import { afterAll, beforeEach, expect, test } from "bun:test";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentId } from "../core/install/agents.ts";
import { captureEnv } from "../test-env.ts";
import { firstAddHint, type NewSkill } from "./first-add.ts";
import { render } from "./style.ts";

const tmp = await mkdtemp(join(tmpdir(), "niksi-first-add-test-"));
const cache = join(tmp, "niksi");
const marker = join(cache, "first-add-hint");
const restoreEnv = captureEnv("XDG_CACHE_HOME");
process.env.XDG_CACHE_HOME = tmp;

beforeEach(async () => {
  await rm(cache, { recursive: true, force: true });
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const skill = (name: string, ...frontmatter: string[]): NewSkill => ({
  name,
  files: [
    {
      path: "SKILL.md",
      mode: "100644",
      content: Buffer.from(["---", ...frontmatter, "---", "body"].join("\n")),
    },
  ],
});

const plain = (name: string, ...more: string[]): NewSkill =>
  skill(name, `name: ${name}`, "description: Tests things.", ...more);

const hint = async (
  skills: NewSkill[],
  agents: AgentId[] = ["claude"],
): Promise<string | undefined> => {
  const line = await firstAddHint(skills, agents);
  return line === undefined ? undefined : render(line);
};

const TYPED = "Try it: type /alpha in Claude Code, or ask for it by name.";

test("only the run that creates the marker gets the line", async () => {
  const lines = await Promise.all(Array.from({ length: 8 }, () => hint([plain("alpha")])));
  expect(lines.filter((line) => line !== undefined)).toEqual([TYPED]);
  expect(await readFile(marker, "utf8")).toBe("");
  expect(await hint([plain("alpha")])).toBeUndefined();
});

test.each([
  ["for another agent", plain("alpha"), ["universal"] as AgentId[]],
  ["hidden from the user", plain("alpha", "user-invocable: false"), undefined],
  ["with an odd user-invocable", plain("alpha", "user-invocable: [true]"), undefined],
  ["without a description", skill("alpha", "name: alpha"), undefined],
  ["without a name", skill("alpha", "description: x"), undefined],
  ["declared under another name", skill("alpha", "name: Alpha", "description: x"), undefined],
])("a skill %s gets the general line", async (_, added, agents) => {
  expect(await hint([added], agents)).toBe("Try it: ask your agent to use alpha.");
});

test.each(["synced", "anthropic-skills", "code-review", "review", "help", "quit", "design-login"])(
  "%s, a name of Claude Code itself, gets the general line",
  async (name) => {
    expect(await hint([plain(name)])).toBe(`Try it: ask your agent to use ${name}.`);
  },
);

test("a skill that an agent may not call by itself is passed over", async () => {
  const manual = plain("manual", "disable-model-invocation: true");
  expect(await hint([manual])).toBeUndefined();
  expect(await hint([manual, plain("alpha")])).toBe(TYPED);
});

test.each([
  ["broken YAML", skill("alpha", "name: [")],
  ["a cycle", plain("alpha", "disable-model-invocation: &cycle [*cycle]")],
  ["no SKILL.md", { name: "alpha", files: [] }],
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
