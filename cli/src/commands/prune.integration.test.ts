import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeLock } from "../core/install/lockfile.ts";
import { cliRunner, recordedLock, type RunCli } from "../test-cli.ts";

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
