import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeLock } from "../core/install/lockfile.ts";
import { cliRunner, makeSkill, recordedLock, type RunCli } from "../test-cli.ts";

let tmp: string;
let runCli: RunCli;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-prune-cli-test-")));
  runCli = cliRunner(tmp);
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const storeEntry = async (sourceKey: string, entry: string): Promise<void> => {
  const dir = join(tmp, "niksi-home", "store", sourceKey, entry);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), "---\nname: x\ndescription: test\n---\n");
};

test("prune names sources and short ids as other commands do, and prints the plan once", async () => {
  const project = join(tmp, "project");
  await mkdir(join(project, ".git"), { recursive: true });
  const recorded = "https://gitlab.com/group/sub/repo";
  await writeFile(join(project, "niksi-lock.json"), serializeLock(recordedLock(recorded, "beta")));
  await storeEntry("github.com_acme_toolkit", "alpha@25778dee96cf");
  await storeEntry("gitlab.com_group_sub_repo", "beta@0123456789ab");

  const result = await runCli(project, "prune", "-y");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("acme/toolkit\n");
  expect(result.stdout).toContain("gitlab.com/group/sub/repo\n");
  expect(result.stdout).not.toContain("github.com_acme_toolkit");
  expect(result.stdout).not.toContain("alpha@25778dee96cf");
  expect(result.stdout.split("alpha@25778dee ")).toHaveLength(2);
  expect(result.stdout.split("beta@01234567 ")).toHaveLength(2);
  expect(result.stdout).toMatch(/└ {2}Pruned 2 store entries, freed .+\.\n/u);
});

test("prune keeps a store directory name with a newline on one row", async () => {
  const project = join(tmp, "newline-project");
  await mkdir(join(project, ".git"), { recursive: true });
  await storeEntry("odd\nkey", "gamma@0123456789ab");

  const result = await runCli(project, "prune", "-y");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("odd^Jkey\n");
});

const storeEntries = async (): Promise<string[]> => {
  const store = join(tmp, "niksi-home", "store");
  const keys = await readdir(store).catch(() => []);
  const nested = await Promise.all(
    keys.map(async (key) => (await readdir(join(store, key))).map((entry) => `${key}/${entry}`)),
  );
  return nested.flat().toSorted();
};

test("prune keeps entries that either lockfile records and deletes the rest", async () => {
  await rm(join(tmp, "niksi-home", "store"), { recursive: true, force: true });
  const project = join(tmp, "kept-project");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(join(project, "skills"), "local");
  await makeSkill(join(project, "skills"), "shared");
  const adds = [
    await runCli(project, "add", "./skills/local", "-p", "--agent", "claude", "-y"),
    await runCli(
      project,
      "add",
      join(project, "skills", "shared"),
      "-g",
      "--agent",
      "claude",
      "-y",
    ),
  ];
  expect(adds.map((result) => result.exitCode)).toEqual([0, 0]);
  const recorded = await storeEntries();
  expect(recorded).toHaveLength(2);
  await storeEntry("github.com_acme_toolkit", "stale@25778dee96cf");
  const listed = async (scope: string) => {
    const result = await runCli(project, "list", scope, "--json");
    expect(result.exitCode).toBe(0);
    return JSON.parse(result.stdout) as { lockfile: string; skills: Record<string, unknown>[] };
  };
  const lockfiles = [(await listed("-p")).lockfile, (await listed("-g")).lockfile];
  const lockText = await Promise.all(lockfiles.map((file) => readFile(file, "utf8")));

  const pruned = await runCli(project, "prune", "-y");

  expect(pruned.exitCode).toBe(0);
  expect(pruned.stdout).toMatch(/Pruned 1 store entry, freed .+\./u);
  expect(await storeEntries()).toEqual(recorded);
  expect(await Promise.all(lockfiles.map((file) => readFile(file, "utf8")))).toEqual(lockText);
  for (const [scope, skill] of [
    ["-p", "local"],
    ["-g", "shared"],
  ] as const) {
    const { skills } = await listed(scope);
    expect(skills.map(({ name, state }) => ({ name, state }))).toEqual([
      { name: skill, state: "installed" },
    ]);
  }
  expect(existsSync(join(project, ".niksi", "skills", "local", "SKILL.md"))).toBe(true);

  const again = await runCli(project, "prune", "-y");
  expect(again.exitCode).toBe(0);
  expect(again.stdout).toContain("Nothing to prune.");
  expect(await storeEntries()).toEqual(recorded);
});

test("prune stops before it deletes anything when a lockfile does not parse", async () => {
  await rm(join(tmp, "niksi-home", "store"), { recursive: true, force: true });
  const project = join(tmp, "broken-project");
  await mkdir(join(project, ".git"), { recursive: true });
  await writeFile(join(project, "niksi-lock.json"), "{not json");
  await storeEntry("github.com_acme_toolkit", "stale@25778dee96cf");

  const result = await runCli(project, "prune", "-y");

  expect(result.exitCode).toBe(1);
  expect(await storeEntries()).toEqual(["github.com_acme_toolkit/stale@25778dee96cf"]);
});
