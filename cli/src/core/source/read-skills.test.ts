import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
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
  await $`git -C ${repo} config uploadpack.allowAnySHA1InWant true`.quiet();
  return repo;
};

const bodies = (read: SkillRead[]): (string[] | Error)[] =>
  read.map((files) =>
    files instanceof Error
      ? files
      : files.map(({ path, content }) => `${path}: ${String(content).split("\n").at(-2)}`),
  );

const loseObject = async (repo: string, name: string): Promise<string> => {
  const oid = (await $`git -C ${repo} rev-parse ${name}`.text()).trim();
  const object = join(repo, ".git", "objects", oid.slice(0, 2), oid.slice(2));
  await rm(object, { force: true });
  return object;
};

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

describe("a failed tree lookup leaves the other skills their first fetch", () => {
  test("when Git quotes a path that sounds like a network failure", async () => {
    const repo = await makeRemote("quoted");
    await makeSkill(repo, "good");
    await makeSkill(repo, "fine");
    const commit = await commitAll(repo, "one");
    const clone = await ensureClone(`file://${repo}`);

    const read = await readSkills(
      clone,
      ["good", "../Could not resolve host", "fine"].map((path) => ({ commit, path })),
    );

    expect(bodies(read)).toEqual([["SKILL.md: # good"], [], ["SKILL.md: # fine"]]);
  });

  test("when the connection fails only while Git looks up a missing commit", async () => {
    const repo = await makeRemote("flaky");
    await makeSkill(repo, "good");
    await makeSkill(repo, "fine");
    const commit = await commitAll(repo, "one");
    const refuse = join(tmp, "refuse");
    // Git calls a program with another name once more, to learn its options.
    const ssh = join(tmp, "flaky-bin", "ssh");
    await mkdir(join(tmp, "flaky-bin"));
    await writeFile(
      ssh,
      `#!/bin/sh
if [ -e '${refuse}' ]; then
  rm '${refuse}'
  echo "ssh: connect to host flaky port 22: Connection refused" >&2
  exit 255
fi
for last; do :; done
exec sh -c "$last"
`,
    );
    await chmod(ssh, 0o755);
    const restore = captureEnv("GIT_SSH_COMMAND");
    process.env.GIT_SSH_COMMAND = ssh;
    try {
      const clone = await ensureClone(`ssh://niksi-test.invalid${repo}`);
      await writeFile(refuse, "");
      const read = await readSkills(clone, [
        { commit, path: "good" },
        { commit: "a".repeat(40), path: "good" },
        { commit, path: "fine" },
      ]);

      expect(existsSync(refuse)).toBeFalse();
      expect(bodies(read)).toEqual([["SKILL.md: # good"], [], ["SKILL.md: # fine"]]);
    } finally {
      restore();
    }
  });

  test("when the directory of one skill is damaged", async () => {
    const repo = await makeRemote("damaged-tree");
    await makeSkill(repo, "good");
    await makeSkill(repo, "broken");
    const commit = await commitAll(repo, "one");
    await loseObject(repo, `${commit}:broken`);

    const read = await readSkills(repo, [
      { commit, path: "broken" },
      { commit, path: "good" },
    ]);

    expect(bodies(read)).toEqual([[], ["SKILL.md: # good"]]);
  });
});

test("a damaged file in the clone fails only its own skill", async () => {
  const repo = await makeRemote("damaged-file");
  await makeSkill(repo, "good");
  await makeSkill(repo, "broken");
  const commit = await commitAll(repo, "one");
  const object = await loseObject(repo, `${commit}:broken/SKILL.md`);
  await writeFile(object, "damaged");

  const [broken, good] = await readSkills(repo, [
    { commit, path: "broken" },
    { commit, path: "good" },
  ]);

  expect(broken).toBeInstanceOf(Error);
  expect(bodies([good!])).toEqual([["SKILL.md: # good"]]);
});
