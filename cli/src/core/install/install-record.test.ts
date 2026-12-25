import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureEnv } from "../../test-env.ts";
import { forgetSkill, readRecord, recordSkill } from "./install-record.ts";

const INTEGRITY = "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const SKILL = {
  integrity: INTEGRITY,
  label: "v1.0.0",
  placement: { kind: "agent-copy" as const, agents: ["claude" as const] },
};

let tmp: string;
let root: string;
let file: string;
let count = 0;
const cwd = process.cwd();
const restoreEnv = captureEnv("HOME", "NIKSI_HOME");

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-record-test-")));
  process.env.HOME = tmp;
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
});

beforeEach(async () => {
  root = join(tmp, `project-${count++}`);
  file = join(root, ".niksi", "installed.json");
  await mkdir(join(root, ".git"), { recursive: true });
  process.chdir(root);
});

afterEach(() => process.chdir(cwd));

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const created = async (): Promise<number> => (await readRecord("project"))["demo"]!.created.length;

const plant = async (text: string): Promise<void> => {
  await mkdir(join(root, ".niksi"), { recursive: true });
  await writeFile(file, text);
};

test("recordSkill keeps each skill, hides the record from Git, and forgetSkill drops one", async () => {
  await recordSkill("project", "demo", SKILL, []);
  await recordSkill("project", "__proto__", SKILL, []);

  expect(Object.keys(await readRecord("project"))).toEqual(["demo", "__proto__"]);
  expect((await readRecord("project"))["demo"]).toEqual({ ...SKILL, created: [] });
  expect(await readFile(join(root, ".niksi", ".gitignore"), "utf8")).toBe("*\n");

  await forgetSkill("project", "demo");
  expect(Object.keys(await readRecord("project"))).toEqual(["__proto__"]);
});

test("recordSkill counts a directory as created only when niksi wrote it, now or before", async () => {
  const dir = join(root, ".claude", "skills", "demo");
  await mkdir(dir, { recursive: true });

  await recordSkill("project", "demo", SKILL, []);
  expect(await created()).toBe(0);
  await recordSkill("project", "demo", SKILL, [dir]);
  expect(await created()).toBe(1);
  await recordSkill("project", "demo", SKILL, []);
  expect(await created()).toBe(1);
});

test("the global record sits beside the global canonical copies", async () => {
  await recordSkill("global", "demo", SKILL, []);

  expect(existsSync(join(tmp, "niksi-home", "installed.json"))).toBe(true);
  expect(existsSync(join(tmp, "niksi-home", ".gitignore"))).toBe(false);
  expect(Object.keys(await readRecord("global"))).toEqual(["demo"]);
  expect(Object.keys(await readRecord("project"))).toEqual([]);
});

test.each([
  ["text that is not JSON", "{"],
  ["another version", JSON.stringify({ version: 2, skills: { demo: { ...SKILL, created: [] } } })],
  ["null", "null"],
  ["no skills", JSON.stringify({ version: 1 })],
])("readRecord counts %s as no record, and the next write replaces it", async (_, text) => {
  await plant(text);
  expect(Object.keys(await readRecord("project"))).toEqual([]);

  await recordSkill("project", "demo", SKILL, []);
  expect(Object.keys(await readRecord("project"))).toEqual(["demo"]);
});

test("readRecord drops an entry it can't trust and keeps the others", async () => {
  const good = { ...SKILL, created: [] };
  await plant(
    JSON.stringify({
      version: 1,
      skills: {
        good,
        "../escape": good,
        "..": good,
        integrity: { ...good, integrity: "sha256-short" },
        agent: { ...good, placement: { kind: "agent-copy", agents: ["../../etc"] } },
        guesses: { ...good, created: Array.from({ length: 1000 }, (_, index) => String(index)) },
      },
    }),
  );

  expect(Object.keys(await readRecord("project"))).toEqual(["good"]);
});

test("a record that is a symlink is neither read nor written", async () => {
  const victim = join(tmp, "victim.json");
  const text = JSON.stringify({ version: 1, skills: { demo: { ...SKILL, created: [] } } });
  await writeFile(victim, text);
  await mkdir(join(root, ".niksi"));
  await symlink(victim, file);

  expect(Object.keys(await readRecord("project"))).toEqual([]);
  await recordSkill("project", "other", SKILL, []);

  expect(await readFile(victim, "utf8")).toBe(text);
});

test("a dangling .gitignore symlink creates no file where it points", async () => {
  await mkdir(join(root, ".niksi"));
  await symlink(join(tmp, "created-by-niksi"), join(root, ".niksi", ".gitignore"));

  await recordSkill("project", "demo", SKILL, []);

  expect(existsSync(join(tmp, "created-by-niksi"))).toBe(false);
});
