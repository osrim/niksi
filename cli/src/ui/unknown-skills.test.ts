import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeLock, type Lockfile } from "../core/install/lockfile.ts";
import { makeSkill, recordedLock } from "../test-cli.ts";
import { captureEnv } from "../test-env.ts";
import { unknownSkillsMessage, type UnknownSkills } from "./unknown-skills.ts";

const cwd = process.cwd();
const restoreEnv = captureEnv("HOME", "NIKSI_HOME", "CLAUDE_HOME", "XDG_CONFIG_HOME");
let home: string;
let project: string;

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "niksi-unknown-test-")));
  project = join(home, "project");
  process.env.HOME = home;
  process.env.NIKSI_HOME = join(home, "niksi-home");
  process.env.CLAUDE_HOME = join(home, ".claude");
  process.env.XDG_CONFIG_HOME = join(home, ".config");
  await mkdir(join(project, ".git"), { recursive: true });
  await mkdir(join(home, "niksi-home"));
  process.chdir(project);
});

afterEach(async () => {
  process.chdir(cwd);
  restoreEnv();
  await rm(home, { recursive: true, force: true });
});

const globalLock = (lock: Lockfile): Promise<void> =>
  writeFile(join(home, "niksi-home", "niksi-lock.json"), serializeLock(lock));

const lines = async (over: Partial<UnknownSkills>): Promise<string[]> => {
  const message = await unknownSkillsMessage({
    command: "remove",
    scope: "project",
    lock: recordedLock("https://github.com/o/r", "alpha", "bravo"),
    typed: ["tidy"],
    installed: ["alpha", "bravo"],
    ...over,
  });
  return String(message).split("\n");
};

test("a name found nowhere lists what is installed", async () => {
  expect(await lines({ typed: ["nope", "nope"] })).toEqual([
    "Not installed (project): nope",
    "Installed: alpha, bravo",
  ]);
  expect(await lines({ typed: ["nope"], installed: [] })).toEqual([
    "Not installed (project): nope",
    "Installed: none",
  ]);
});

const INSTALLED = ["alpha", "bravo", "handoff"];

test("a near name replaces the list, and a name with no near one still gets it", async () => {
  expect(await lines({ typed: ["handof"], installed: INSTALLED })).toEqual([
    "Not installed (project): handof",
    "Did you mean handoff?",
  ]);
  expect(await lines({ typed: ["handof", "alhpa", "hndoff"], installed: INSTALLED })).toEqual([
    "Not installed (project): handof, alhpa, hndoff",
    "Did you mean handoff, alpha?",
  ]);
  expect(await lines({ typed: ["handof", "nope"], installed: INSTALLED })).toEqual([
    "Not installed (project): handof, nope",
    "Did you mean handoff?",
    "Installed: alpha, bravo, handoff",
  ]);
});

test("a name found elsewhere gets no guess", async () => {
  await globalLock(recordedLock("https://github.com/o/r", "handof"));

  expect(await lines({ typed: ["handof"], installed: INSTALLED })).toEqual([
    "Not installed (project): handof",
    "handof is installed in global scope.",
    "Run `nik remove handof -g`.",
  ]);
});

test("a source that is spelled like a name gets no guess", async () => {
  expect(await lines({ typed: ["hand/off", "./handoff"], installed: INSTALLED })).toEqual([
    "Not installed (project): hand/off, ./handoff",
    "Installed: alpha, bravo, handoff",
  ]);
});

test("one command covers every name in the other scope, and the list helps with the rest", async () => {
  await globalLock(recordedLock("https://github.com/o/r", "tidy", "-dash"));

  expect(await lines({ typed: ["tidy", "-dash", "nope"] })).toEqual([
    "Not installed (project): tidy, -dash, nope",
    "tidy, -dash are installed in global scope.",
    "Run `nik remove -g -- tidy -dash`.",
    "Installed: alpha, bravo",
  ]);
});

test("a skill in the other scope that is also a folder here gets both answers", async () => {
  await globalLock(recordedLock("https://github.com/o/r", "tidy"));
  await makeSkill(join(project, ".claude", "skills"), "tidy");

  expect(await lines({})).toEqual([
    "Not installed (project): tidy",
    "tidy is installed in global scope.",
    "Run `nik remove tidy -g`.",
    "tidy is in .claude/skills/tidy, but niksi does not track it.",
    "Run `nik adopt tidy -p` to track it.",
  ]);
});

test("an untracked folder in the other scope is adopted there", async () => {
  await makeSkill(join(home, ".claude", "skills"), "tidy");

  expect(await lines({})).toEqual([
    "Not installed (project): tidy",
    "tidy is in ~/.claude/skills/tidy, but niksi does not track it.",
    "Run `nik adopt tidy -g` to track it.",
  ]);
});

test("copies that differ are named without a command, because adopt refuses them", async () => {
  await makeSkill(join(project, ".agents", "skills"), "tidy", "one\n");
  await makeSkill(join(project, ".claude", "skills"), "tidy", "two\n");

  expect(await lines({})).toEqual([
    "Not installed (project): tidy",
    "tidy is in .agents/skills/tidy, .claude/skills/tidy, but niksi does not track it.",
  ]);
});

test("the state in the other scope decides the command", async () => {
  const lock = recordedLock("https://github.com/o/r", "on", "off");
  lock.skills["off"]!.disabled = true;
  await globalLock(lock);
  const typed = ["on", "off"];

  expect(await lines({ command: "update", typed })).toEqual([
    "Not installed (project): on, off",
    "off is disabled in global scope.",
    "Run `nik enable off -g` first.",
    "on is installed in global scope.",
    "Run `nik update on -g`.",
  ]);
  expect(await lines({ command: "enable", typed })).toEqual([
    "Not installed (project): on, off",
    "on is already enabled in global scope.",
    "off is disabled in global scope.",
    "Run `nik enable off -g`.",
  ]);
  expect(await lines({ command: "disable", typed })).toEqual([
    "Not installed (project): on, off",
    "off is already disabled in global scope.",
    "on is installed in global scope.",
    "Run `nik disable on -g`.",
  ]);
});

test("disable prints no command for the only copy of a skill, because it refuses to delete it", async () => {
  const dir = join(home, ".claude", "skills", "tidy");
  await makeSkill(join(home, ".claude", "skills"), "tidy");
  const lock = recordedLock(`local:${dir}`, "tidy");
  Object.assign(lock.skills["tidy"]!, { path: "", copy: true, agents: ["claude"] });
  await globalLock(lock);

  expect(await lines({ command: "disable" })).toEqual([
    "Not installed (project): tidy",
    "tidy is installed in global scope, but disabling would delete the only copy.",
  ]);
});

test("a source names the skills it selects in the other scope", async () => {
  await globalLock(recordedLock("https://github.com/o/r", "tidy", "zeta"));

  expect(
    await lines({
      command: "disable",
      typed: ["o/r"],
      select: (_, lock) => Object.keys(lock.skills),
    }),
  ).toEqual([
    "Not installed (project): o/r",
    "tidy, zeta are installed in global scope.",
    "Run `nik disable o/r -g`.",
  ]);
});

test("a broken lockfile or an unreadable folder comes after the first error", async () => {
  await writeFile(join(home, "niksi-home", "niksi-lock.json"), '{"lockfileVersion":9}');
  const skill = join(project, ".claude", "skills", "tidy");
  await makeSkill(join(project, ".claude", "skills"), "tidy");
  await writeFile(join(skill, "secret.md"), "x");
  await chmod(join(skill, "secret.md"), 0o000);

  expect(await lines({})).toEqual([
    "Not installed (project): tidy",
    "Installed: alpha, bravo",
    "Could not check global scope: ~/niksi-home/niksi-lock.json: unsupported lockfile version 9",
  ]);
});
