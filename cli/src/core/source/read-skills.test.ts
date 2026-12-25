import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { commitAll, initRepo, makeSkill } from "../../test-cli.ts";
import { captureEnv } from "../../test-env.ts";
import { ensureClone, git, UnreachableError } from "./git.ts";
import type { SkillRead } from "./index.ts";
import { readSkills } from "./read-skills.ts";

let tmp: string;
const restoreEnv = captureEnv("XDG_CACHE_HOME");

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "niksi-read-skills-test-"));
  process.env.XDG_CACHE_HOME = join(tmp, "cache");
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const makeRemote = async (name: string): Promise<string> => {
  const repo = join(tmp, name);
  await mkdir(repo, { recursive: true });
  await initRepo(repo);
  await $`git -C ${repo} config uploadpack.allowFilter true`.quiet();
  return repo;
};

const bodies = (read: SkillRead[]): (string[] | Error)[] =>
  read.map((files) =>
    files instanceof Error
      ? files
      : files.map(({ path, content }) => `${path}: ${String(content).split("\n").at(-2)}`),
  );

test("reads skills of several commits in the order asked, and finds nothing where nothing is", async () => {
  const repo = await makeRemote("commits");
  await makeSkill(repo, "über", "one\n");
  await makeSkill(repo, "plain", "one\n");
  await makeSkill(repo, "plain-longer", "other\n");
  const first = await commitAll(repo, "one");
  await makeSkill(repo, "plain", "two\n");
  const second = await commitAll(repo, "two");
  const clone = await ensureClone(`file://${repo}`);

  const read = await readSkills(clone, [
    { commit: second, path: "plain" },
    { commit: first, path: "über" },
    { commit: first, path: "nowhere" },
    { commit: "a".repeat(40), path: "plain" },
    { commit: first, path: "plain" },
    { path: "plain" },
  ]);

  expect(bodies(read)).toEqual([
    ["SKILL.md: two"],
    ["SKILL.md: one"],
    [],
    [],
    ["SKILL.md: one"],
    new Error("git source: no commit to read"),
  ]);
});

test("a file name that is not UTF-8 fails only its own skill", async () => {
  const repo = await makeRemote("names");
  await makeSkill(repo, "good");
  const good = await commitAll(repo, "good");
  const blob = (await $`git -C ${repo} rev-parse ${good}:good/SKILL.md`.text()).trim();
  const tree = async (lines: Buffer): Promise<string> =>
    (await git(["mktree", "-z"], repo, undefined, lines)).out;
  const bad = await tree(
    Buffer.concat([Buffer.from(`100644 blob ${blob}\t`), Buffer.from([0xff, 0])]),
  );
  const goodTree = (await $`git -C ${repo} rev-parse ${good}:good`.text()).trim();
  const root = await tree(
    Buffer.from(`040000 tree ${bad}\tbad\u0000040000 tree ${goodTree}\tgood\u0000`),
  );

  const [first, second] = await readSkills(repo, [
    { commit: root, path: "bad" },
    { commit: root, path: "good" },
  ]);

  expect((first as Error).message).toContain("not valid UTF-8");
  expect(bodies([second!])).toEqual([["SKILL.md: # good"]]);
});

test("a source that is gone still gives the skills that the clone holds", async () => {
  const repo = await makeRemote("gone");
  await makeSkill(repo, "held");
  await makeSkill(repo, "absent");
  await writeFile(join(repo, "absent", "notes.md"), "notes\n");
  const commit = await commitAll(repo, "one");
  const clone = await ensureClone(`file://${repo}`);
  await readSkills(clone, [{ commit, path: "held" }]);
  await rename(repo, `${repo}-moved`);

  const [absent, held] = await readSkills(clone, [
    { commit, path: "absent" },
    { commit, path: "held" },
  ]);

  expect(absent).toBeInstanceOf(UnreachableError);
  expect(bodies([held!])).toEqual([["SKILL.md: # held"]]);
});

test("one path that Git refuses or could read as a pattern leaves the other skills alone", async () => {
  const repo = await makeRemote("odd-paths");
  await makeSkill(repo, "good");
  await makeSkill(repo, ":(foo)bad", "odd\n");
  await makeSkill(repo, "[ab]", "brackets\n");
  await makeSkill(repo, "a", "not asked for\n");
  const commit = await commitAll(repo, "one");
  const clone = await ensureClone(`file://${repo}`);

  const read = await readSkills(
    clone,
    ["good", "../stale", ":(foo)bad", "/etc", "[ab]"].map((path) => ({ commit, path })),
  );

  expect(bodies(read)).toEqual([
    ["SKILL.md: # good"],
    [],
    ["SKILL.md: odd"],
    [],
    ["SKILL.md: brackets"],
  ]);
});
