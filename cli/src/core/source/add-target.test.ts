import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { commitAll, initRepo, tagHead } from "../../test-cli.ts";
import { captureEnv } from "../../test-env.ts";
import { addTarget, type WantedSkill } from "./add-target.ts";
import { GitSource } from "./git-source.ts";
import { matchSkill } from "./match.ts";

let tmp: string;
let source: GitSource;
let rootSource: GitSource;
const restoreEnv = captureEnv("XDG_CACHE_HOME");

const repoWith = async (name: string, skills: Record<string, string>): Promise<string> => {
  const repo = join(tmp, name);
  await mkdir(repo);
  await initRepo(repo);
  for (const [dir, declared] of Object.entries(skills)) {
    await mkdir(join(repo, dir), { recursive: true });
    await writeFile(join(repo, dir, "SKILL.md"), `---\nname: ${declared}\n---\n`);
  }
  return repo;
};

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-add-target-test-")));
  process.env.XDG_CACHE_HOME = join(tmp, "cache");
  const repo = await repoWith("repo", {
    "skills/base": "Base Skill",
    "skills/one": "Twin",
    "skills/two": "Twin",
    "plugins/x/skills/base": "Base Skill",
    ".claude/skills/hidden": "hidden",
  });
  await commitAll(repo, "skills");
  await tagHead(repo, "v1.0.0");
  await tagHead(repo, "release/1");
  source = new GitSource(`file://${repo}`);
  const rootRepo = await repoWith("root", { ".": "Root Skill" });
  await commitAll(rootRepo, "root");
  rootSource = new GitSource(`file://${rootRepo}`);
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const typed = async (from: GitSource, wanted: WantedSkill): Promise<string[] | undefined> => {
  const target = await addTarget(from, wanted);
  return target && [target.coordinate, target.selector, target.name];
};

test("addTarget selects a skill by its path, and a root skill by its name", async () => {
  const { id } = source;
  const base = { name: "Base Skill", path: "skills/base" };
  expect(await typed(source, base)).toEqual([id, "skills/base", "base-skill"]);
  expect(await typed(source, { ...base, pinned: "v1.0.0" })).toEqual([
    `${id}@v1.0.0`,
    "skills/base",
    "base-skill",
  ]);
  expect(await typed(source, { name: "Twin", path: "skills/two" })).toEqual([
    id,
    "skills/two",
    "twin",
  ]);
  expect(await typed(rootSource, { name: "Root Skill", path: "" })).toEqual([
    rootSource.id,
    "root-skill",
    "root-skill",
  ]);
});

test("addTarget is undefined unless the path, the name, and the ref all hold", async () => {
  for (const wanted of [
    { name: "Base Skill" },
    { name: "Other", path: "skills/base" },
    { name: "gone", path: "skills/gone" },
    { name: "hidden", path: ".claude/skills/hidden" },
    { name: "Base Skill", path: "skills/base", pinned: "release/1" },
  ]) {
    expect(await typed(source, wanted)).toBeUndefined();
  }
});

test("after matchSkill, addTarget reads the clone alone", async () => {
  const repo = await repoWith("partial", { "skills/one": "one", "skills/unrelated": "unrelated" });
  await commitAll(repo, "skills");
  await $`git -C ${repo} config uploadpack.allowFilter true`.quiet();
  const partial = new GitSource(`file://${repo}`);
  const wanted = { name: "one", path: "skills/one" };
  expect(await matchSkill(partial, { ...wanted, files: [] })).toBeUndefined();

  const trace = join(tmp, "trace.json");
  const restoreTrace = captureEnv("GIT_TRACE2_EVENT");
  process.env.GIT_TRACE2_EVENT = trace;
  try {
    expect(await addTarget(partial, wanted)).toMatchObject({ selector: "skills/one" });
  } finally {
    restoreTrace();
  }
  const commands = (await readFile(trace, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { event: string; name?: string })
    .filter(({ event }) => event === "cmd_name")
    .map(({ name }) => name);
  // Four to resolve the revision, then the tree, the skill's tree, and its files.
  expect(commands).toEqual([
    "symbolic-ref",
    "rev-parse",
    "for-each-ref",
    "rev-parse",
    "ls-tree",
    "ls-tree",
    "cat-file",
  ]);
});
