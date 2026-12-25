import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitAll, initRepo, tagHead } from "../../test-cli.ts";
import { captureEnv } from "../../test-env.ts";
import { addTarget, type WantedSkill } from "./add-target.ts";
import { GitSource } from "./git-source.ts";

let tmp: string;
let source: GitSource;
let rootSource: GitSource;
let commit: string;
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
  commit = await commitAll(repo, "skills");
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

const typed = async (from: GitSource, wanted: WantedSkill): Promise<[string, string?]> => {
  const { coordinate, skill } = await addTarget(from, wanted, "project");
  return skill === undefined ? [coordinate] : [coordinate, skill.selector];
};

test("addTarget names a skill by the selector that nik add accepts", async () => {
  const { id } = source;
  expect(await typed(source, { name: "Base Skill", path: "skills/base" })).toEqual([
    id,
    "base-skill",
  ]);
  expect(await typed(source, { name: "Base Skill" })).toEqual([id, "base-skill"]);
  expect(await typed(source, { name: "Twin", path: "skills/two" })).toEqual([id, "skills/two"]);
  expect(await typed(source, { name: "Base Skill", path: "plugins/x/skills/base" })).toEqual([
    id,
    "plugins/x/skills/base",
  ]);
  expect(await typed(rootSource, { name: "Root Skill", path: "" })).toEqual([
    rootSource.id,
    "root-skill",
  ]);
});

test("addTarget pins the ref, or its commit when the ref cannot follow @", async () => {
  const wanted = { name: "Base Skill", path: "skills/base" };
  expect(await typed(source, { ...wanted, pinned: "v1.0.0" })).toEqual([
    `${source.id}@v1.0.0`,
    "base-skill",
  ]);
  expect(await typed(source, { ...wanted, pinned: "release/1" })).toEqual([
    `${source.id}@${commit}`,
    "base-skill",
  ]);
});

test("addTarget gives the source alone when nothing selects the skill for sure", async () => {
  for (const wanted of [
    { name: "Twin" },
    { name: "gone", path: "skills/gone" },
    { name: "hidden", path: ".claude/skills/hidden" },
  ]) {
    expect(await typed(source, wanted)).toEqual([source.id]);
  }
});
