import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, realpath, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { $ } from "bun";
import {
  cliRunner,
  commitAll,
  initRepo,
  makeSkill,
  type RunCli,
  type RunResult,
} from "../test-cli.ts";
import { captureEnv } from "../test-env.ts";

let tmp: string;
let runCli: RunCli;
const restoreEnv = captureEnv("HOME", "NIKSI_HOME");

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-untracked-cli-test-")));
  process.env.HOME = tmp;
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  runCli = cliRunner(tmp);
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const MINE = "my own words\n";

const folderOf = (project: string): string => join(project, ".niksi", "skills", "grilling");

const readSkill = (dir: string): Promise<string> => readFile(join(dir, "SKILL.md"), "utf8");

const add = (project: string, source: string, ...names: string[]): Promise<RunResult> =>
  runCli(project, "add", source, ...names, "-p", "--agent", "claude", "-y");

const recordedNames = async (project: string): Promise<string[]> =>
  Object.keys(JSON.parse(await readFile(join(project, "niksi-lock.json"), "utf8")).skills);

const installed = async (name: string): Promise<{ project: string; source: string }> => {
  const project = join(tmp, `${name}-project`);
  const source = join(tmp, `${name}-source`);
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "grilling");
  await makeSkill(source, "wayfinder");
  expect((await add(project, source, "grilling")).exitCode).toBe(0);
  return { project, source };
};

const dropEntry = (project: string): Promise<void> => rm(join(project, "niksi-lock.json"));

const dropRecord = (project: string): Promise<void> =>
  rm(join(project, ".niksi", "installed"), { recursive: true });

const moveCommand = (output: string): string => /`(mv [^`]+)`/u.exec(output)?.[1] ?? "";

test("add leaves a folder that remove kept, adds the rest, and names a command that clears the way", async () => {
  const { project, source } = await installed("kept");
  const moved = `${source}-moved`;
  await rename(source, moved);
  expect((await runCli(project, "remove", "grilling", "-y")).exitCode).toBe(0);
  await appendFile(join(folderOf(project), "SKILL.md"), MINE);

  const refused = await add(project, moved, "grilling", "wayfinder");

  expect(refused.exitCode).toBe(1);
  expect(await readSkill(folderOf(project))).toEndWith(MINE);
  expect(await recordedNames(project)).toEqual(["wayfinder"]);
  expect(refused.stdout).toContain("Failed (1)");
  expect(refused.stderr).toContain(
    `grilling: niksi skipped this skill because ${join(".niksi", "skills", "grilling")} exists but is unmanaged.`,
  );

  await $`sh -c ${moveCommand(refused.stderr)}`.cwd(project).quiet();
  const added = await add(project, moved, "grilling");

  expect(added.exitCode).toBe(0);
  expect(await readSkill(`${folderOf(project)}.old`)).toEndWith(MINE);
  expect(await readSkill(join(project, ".claude", "skills", "grilling"))).not.toContain(MINE);
});

test("the command moves to a free name, and works for the global folder from any directory", async () => {
  const home = join(tmp, "global home");
  const elsewhere = join(home, "work", "deep");
  const run = cliRunner(home);
  await mkdir(elsewhere, { recursive: true });
  const source = join(home, "source");
  await makeSkill(source, "grilling");
  const folder = join(home, "niksi-home", "skills", "grilling");
  const flags = ["-g", "--agent", "claude", "-y"];
  for (const kept of [folder, `${folder}.old`]) {
    await makeSkill(join(kept, ".."), kept.slice(kept.lastIndexOf("/") + 1), MINE);
  }

  const refused = await run(elsewhere, "add", source, "grilling", ...flags);

  expect(refused.exitCode).toBe(1);
  await $`sh -c ${moveCommand(refused.stderr)}`.cwd(elsewhere).quiet();
  expect(await readSkill(`${folder}.old`)).toEndWith(MINE);
  expect(await readSkill(`${folder}.old-2`)).toEndWith(MINE);
  expect((await run(elsewhere, "add", source, "grilling", ...flags)).exitCode).toBe(0);
});

test("the command works from inside the folder it moves", async () => {
  const { project, source } = await installed("inside");
  await dropEntry(project);
  await appendFile(join(folderOf(project), "SKILL.md"), MINE);

  const refused = await add(folderOf(project), source, "grilling");

  expect(refused.stderr).toContain(`${join(".niksi", "skills", "grilling")} exists`);
  await $`sh -c ${moveCommand(refused.stderr)}`.cwd(folderOf(project)).quiet();
  expect(await readSkill(`${folderOf(project)}.old`)).toEndWith(MINE);
});

test("add leaves an edited leftover that install kept", async () => {
  const { project, source } = await installed("leftover");
  await add(project, source, "wayfinder");
  const lockfile = join(project, "niksi-lock.json");
  const lock = JSON.parse(await readFile(lockfile, "utf8"));
  delete lock.skills.grilling;
  await Bun.write(lockfile, JSON.stringify(lock));
  await appendFile(join(folderOf(project), "SKILL.md"), MINE);
  const kept = await runCli(project, "install");
  expect(kept.stdout).toContain("Kept 1 edited skill that niksi-lock.json no longer has: grilling");

  const refused = await add(project, source, "grilling");

  expect(refused.exitCode).toBe(1);
  expect(await readSkill(folderOf(project))).toEndWith(MINE);
});

test("add replaces an untracked folder that niksi wrote and nobody changed", async () => {
  const { project, source } = await installed("proven");
  await dropEntry(project);
  await makeSkill(source, "grilling", "next version\n");

  const added = await add(project, source, "grilling");

  expect(added.exitCode).toBe(0);
  expect(await readSkill(folderOf(project))).toEndWith("next version\n");
});

test("without a record, add takes over an identical folder and leaves a different one", async () => {
  const { project, source } = await installed("no-record");
  const notes = join(folderOf(project), "node_modules", "notes");
  await mkdir(notes, { recursive: true });
  await dropEntry(project);
  await dropRecord(project);

  expect((await add(project, source, "grilling")).exitCode).toBe(0);
  expect(await recordedNames(project)).toEqual(["grilling"]);
  expect(existsSync(notes)).toBe(true);

  await dropEntry(project);
  await rm(join(project, ".niksi", "installed"), { recursive: true, force: true });
  await makeSkill(source, "grilling", "next version\n");

  expect((await add(project, source, "grilling")).exitCode).toBe(1);
  expect(await readSkill(folderOf(project))).not.toContain("next version");
});

test("install takes over an identical folder for an entry that comes back, and keeps a different one", async () => {
  const { project, source } = await installed("entry-back");
  const lockfile = join(project, "niksi-lock.json");
  const withEntry = await readFile(lockfile, "utf8");
  await rename(source, `${source}-away`);
  expect((await runCli(project, "remove", "grilling", "-y")).exitCode).toBe(0);
  await rename(`${source}-away`, source);
  await Bun.write(lockfile, withEntry);

  const same = await runCli(project, "install");

  expect(same.exitCode).toBe(0);
  expect(same.stdout).toContain("1 skill in place: 0 written, 1 already present");

  await dropRecord(project);
  await appendFile(join(folderOf(project), "SKILL.md"), MINE);
  const edited = await runCli(project, "install");

  expect(edited.exitCode).toBe(1);
  expect(edited.stdout).toContain("Kept your edits (1)");
  expect(await readSkill(folderOf(project))).toEndWith(MINE);
});

test("each skill of one Git batch is judged on its own", async () => {
  const project = join(tmp, "batch-project");
  const repo = join(tmp, "batch-repo");
  const skills = join(project, ".niksi", "skills");
  await mkdir(join(project, ".git"), { recursive: true });
  for (const name of ["different", "fresh", "identical", "proven"]) {
    await makeSkill(join(repo, "skills"), name);
  }
  await initRepo(repo);
  await commitAll(repo, "one");
  expect((await add(project, `file://${repo}`, "proven")).exitCode).toBe(0);
  await dropEntry(project);
  await makeSkill(join(repo, "skills"), "proven", "next version\n");
  await commitAll(repo, "two");
  await makeSkill(skills, "different", MINE);
  await makeSkill(skills, "identical");

  const added = await add(project, `file://${repo}`, "--all");

  expect(added.exitCode).toBe(1);
  expect(await recordedNames(project)).toEqual(["fresh", "identical", "proven"]);
  expect(await readSkill(join(skills, "different"))).toEndWith(MINE);
  expect(await readSkill(join(skills, "proven"))).toEndWith("next version\n");
  expect(added.stderr).toContain(join(".niksi", "skills", "different.old"));
});
