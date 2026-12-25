import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureEnv } from "../../test-env.ts";
import type { SkillFile } from "../skill/files.ts";
import { integrityOf } from "../skill/integrity.ts";
import {
  forgetSkill,
  placeState,
  readRecord,
  recordOf,
  recordSkill,
  type WrittenPlace,
} from "./install-record.ts";
import { replaceDir } from "./replace.ts";
import { identityOf } from "./target.ts";

const FILES: SkillFile[] = [{ path: "SKILL.md", content: Buffer.from("hello\n"), mode: "100644" }];
const SKILL = {
  label: "v1.0.0",
  placement: { kind: "agent-copy" as const, agents: ["claude" as const] },
};

let tmp: string;
let root: string;
let folder: string;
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
  folder = join(root, ".niksi", "installed");
  await mkdir(join(root, ".git"), { recursive: true });
  process.chdir(root);
});

afterEach(() => process.chdir(cwd));

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const names = async (scope: "project" | "global" = "project"): Promise<string[]> =>
  Object.keys(await readRecord(scope));

const plant = async (file: string, text: string): Promise<void> => {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, file), text);
};

const planted = (fields: object = {}): string =>
  JSON.stringify({ version: 1, name: "demo", ...SKILL, written: [], ...fields });

const write = async (path: string): Promise<WrittenPlace> => {
  const { identity } = await replaceDir(path, FILES);
  return { path, identity, integrity: integrityOf(FILES) };
};

const stateOf = async (path: string): Promise<string> =>
  placeState("project", await recordOf("project", "demo"), path);

test("each skill has its own record, hidden from Git, and forgetSkill drops one", async () => {
  await recordSkill("project", "demo", SKILL, []);
  await recordSkill("project", "__proto__", SKILL, []);

  expect(await names()).toEqual(["__proto__", "demo"]);
  expect(await recordOf("project", "demo")).toMatchObject({ ...SKILL, written: [] });
  expect((await readdir(folder)).toSorted()).toEqual(["__proto__.json", "demo.json"]);
  expect(await readFile(join(root, ".niksi", ".gitignore"), "utf8")).toBe("*\n");

  await forgetSkill("project", "demo");
  expect(await names()).toEqual(["__proto__"]);
});

test("parallel writers keep each other's skills, and a removed skill stays removed", async () => {
  const old = ["old-1", "old-2", "old-3"];
  const added = ["new-1", "new-2", "new-3"];
  for (const name of old) await recordSkill("project", name, SKILL, []);

  await Promise.all([
    ...added.map((name) => recordSkill("project", name, SKILL, [])),
    ...old.map((name) => forgetSkill("project", name)),
  ]);

  expect(await names()).toEqual(added);
});

test("only a place that niksi wrote and nobody changed is unchanged", async () => {
  const dir = join(root, ".claude", "skills", "demo");
  const other = join(root, ".agents", "skills", "demo");
  await write(other);
  await recordSkill("project", "demo", SKILL, [await write(dir)]);

  expect(await stateOf(dir)).toBe("unchanged");
  expect(await stateOf(other)).toBe("not-created");

  await writeFile(join(dir, "SKILL.md"), "mine\n");
  expect(await stateOf(dir)).toBe("edited");
  await writeFile(join(dir, "SKILL.md"), "hello\n");
  await mkdir(join(dir, "node_modules"));
  expect(await stateOf(dir)).toBe("edited");
  await rename(dir, join(root, "aside"));
  await write(dir);
  expect(await stateOf(dir)).toBe("not-created");
});

test("a place keeps its proof until niksi writes it again or it becomes the user's own", async () => {
  const dir = join(root, ".claude", "skills", "demo");
  const other = join(root, ".agents", "skills", "demo");
  await recordSkill("project", "demo", SKILL, [await write(dir)]);
  await recordSkill("project", "demo", SKILL, [await write(other)]);
  expect([await stateOf(dir), await stateOf(other)]).toEqual(["unchanged", "unchanged"]);

  await recordSkill("project", "demo", SKILL, [await write(dir)]);
  expect(await stateOf(dir)).toBe("unchanged");
  expect((await recordOf("project", "demo"))!.written).toHaveLength(2);

  await recordSkill("project", "demo", SKILL, null);
  expect([await stateOf(dir), await stateOf(other)]).toEqual(["not-created", "not-created"]);
});

test("two agent directories that are one place share the last proof", async () => {
  await mkdir(join(root, ".claude", "skills"), { recursive: true });
  await mkdir(join(root, ".agents"));
  await symlink("../.claude/skills", join(root, ".agents", "skills"));
  const dir = join(root, ".claude", "skills", "demo");
  const alias = join(root, ".agents", "skills", "demo");

  await recordSkill("project", "demo", SKILL, [await write(dir), await write(alias)]);

  expect([await stateOf(dir), await stateOf(alias)]).toEqual(["unchanged", "unchanged"]);
});

test("a link that niksi wrote is not proven by another link with the same target", async () => {
  const link = join(root, "demo");
  await symlink("elsewhere", link);
  await recordSkill("project", "demo", SKILL, [{ path: link, identity: await identityOf(link) }]);
  expect(await stateOf(link)).toBe("unchanged");

  await rename(link, join(root, "aside"));
  await symlink("elsewhere", link);
  expect(await stateOf(link)).toBe("not-created");
});

test("a file system without birth times gives no proof", async () => {
  const dir = join(root, ".claude", "skills", "demo");
  await recordSkill("project", "demo", SKILL, [{ ...(await write(dir)), identity: undefined }]);

  expect(await stateOf(dir)).toBe("not-created");
});

test("the global record sits beside the global canonical copies", async () => {
  await recordSkill("global", "demo", SKILL, []);

  expect(existsSync(join(tmp, "niksi-home", "installed", "demo.json"))).toBe(true);
  expect(existsSync(join(tmp, "niksi-home", ".gitignore"))).toBe(false);
  expect(await names("global")).toEqual(["demo"]);
  expect(await names()).toEqual([]);
});

test.each([
  ["text that is not JSON", "{"],
  ["another version", planted({ version: 2, extra: "unrelated" })],
  ["null", "null"],
  ["an unknown placement", planted({ placement: { kind: "archive" } })],
])("a record that is %s proves nothing and stays as it is", async (_, text) => {
  await plant("demo.json", text);

  expect(await names()).toEqual([]);
  await recordSkill("project", "demo", SKILL, []);
  await forgetSkill("project", "demo");

  expect(await readFile(join(folder, "demo.json"), "utf8")).toBe(text);
});

test("readRecord drops a file it can't trust and keeps the others", async () => {
  const integrity = { path: "x", inode: "1", born: "1", kind: "directory", integrity: "sha256-x" };
  await plant("good.json", planted({ name: "good" }));
  await plant("escape.json", planted({ name: "../escape" }));
  await plant("other.json", planted({ name: "another" }));
  await plant("integrity.json", planted({ name: "integrity", written: [integrity] }));
  const agents = { kind: "agent-copy", agents: ["../../etc"] };
  await plant("agent.json", planted({ name: "agent", placement: agents }));

  expect(await names()).toEqual(["good"]);
});

test.each([".niksi", ".niksi/skills", ".niksi/installed", ".niksi/installed/demo.json"])(
  "a record behind a symlinked %s is neither read nor written",
  async (link) => {
    await plant("demo.json", planted());
    await mkdir(join(root, ".niksi", "skills"));
    const elsewhere = join(tmp, `elsewhere-${count}`);
    await rename(join(root, link), elsewhere);
    await symlink(elsewhere, join(root, link));

    expect(await names()).toEqual([]);
    await recordSkill("project", "demo", { ...SKILL, label: "v2.0.0" }, []);
    await forgetSkill("project", "demo");

    expect(await readFile(join(folder, "demo.json"), "utf8")).toBe(planted());
  },
);

test("a dangling .gitignore symlink creates no file where it points", async () => {
  await mkdir(join(root, ".niksi"));
  await symlink(join(tmp, "created-by-niksi"), join(root, ".niksi", ".gitignore"));

  await recordSkill("project", "demo", SKILL, []);

  expect(existsSync(join(tmp, "created-by-niksi"))).toBe(false);
});
