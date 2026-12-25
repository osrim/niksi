import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  chmod,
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
  directoryState,
  endProofs,
  originOf,
  retireProofs,
  forgetSkill,
  readRecord,
  recordOf,
  recordSkill,
  wroteLink,
  type WrittenPlace,
} from "./install-record.ts";
import { replaceDir } from "./replace.ts";
import { identityOf } from "./target.ts";

const FILES: SkillFile[] = [{ path: "SKILL.md", content: Buffer.from("hello\n"), mode: "100644" }];
const COPY = { copy: true as const };

const OTHER = `sha256-${"A".repeat(43)}=`;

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
  JSON.stringify({
    version: 1,
    scope: "project",
    name: "demo",
    label: "v1",
    written: [],
    ...fields,
  });

const write = async (path: string): Promise<WrittenPlace> => {
  const { identity } = await replaceDir(path, FILES);
  return { path, identity, integrity: integrityOf(FILES) };
};

const record = (
  written: WrittenPlace[] = [],
  name = "demo",
  scope: "project" | "global" = "project",
): Promise<void> => recordSkill(scope, name, "v1.0.0", COPY, written);

const stateOf = async (path: string): Promise<string> =>
  directoryState("project", await recordOf("project", "demo"), path);

test("each skill has its own record, hidden from Git, and forgetSkill drops one", async () => {
  await record();
  await record([], "__proto__");

  expect(await names()).toEqual(["__proto__", "demo"]);
  expect(await recordOf("project", "demo")).toMatchObject({
    label: "v1.0.0",
    copy: true,
    written: [],
  });
  expect((await readdir(folder)).toSorted()).toEqual(["__proto__.json", "demo.json"]);
  expect(await readFile(join(root, ".niksi", ".gitignore"), "utf8")).toBe("*\n");

  await forgetSkill("project", "demo");
  expect(await names()).toEqual(["__proto__"]);
});

test("parallel writers keep each other's skills, and a removed skill stays removed", async () => {
  const old = ["old-1", "old-2", "old-3"];
  const added = ["new-1", "new-2", "new-3"];
  for (const name of old) await record([], name);

  await Promise.all([
    ...added.map((name) => record([], name)),
    ...old.map((name) => forgetSkill("project", name)),
  ]);

  expect(await names()).toEqual(added);
});

test("only a place that niksi wrote and nobody changed is unchanged", async () => {
  const dir = join(root, ".claude", "skills", "demo");
  const other = join(root, ".agents", "skills", "demo");
  await write(other);
  await record([await write(dir)]);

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
  await record([await write(dir)]);
  await record([await write(other)]);
  expect([await stateOf(dir), await stateOf(other)]).toEqual(["unchanged", "unchanged"]);

  await record([await write(dir)]);
  expect(await stateOf(dir)).toBe("unchanged");
  expect((await recordOf("project", "demo"))!.written).toHaveLength(2);

  await endProofs("project", "demo");
  await record();
  expect([await stateOf(dir), await stateOf(other)]).toEqual(["not-created", "not-created"]);
});

const from = (source: string, integrity: string): object => ({ source, path: "demo", integrity });

test("each directory keeps the source that wrote it, until another source has its content", async () => {
  const dir = join(root, ".claude", "skills", "demo");
  const other = join(root, ".agents", "skills", "demo");
  const first = await write(dir);
  const second = { ...(await write(other)), integrity: OTHER };
  const recordFrom = (source: string, integrity: string, written: WrittenPlace[]): Promise<void> =>
    recordSkill("project", "demo", "", from(source, integrity), written);
  const origins = (): Promise<unknown[]> =>
    Promise.all([dir, other].map((path) => originOf("project", "demo", path)));

  await recordFrom("local:/a", first.integrity!, [first]);
  await recordFrom("local:/b", OTHER, [second]);
  expect(await origins()).toEqual([from("local:/a", first.integrity!), from("local:/b", OTHER)]);

  await writeFile(join(dir, "SKILL.md"), "edited\n");
  await recordFrom("local:/c", first.integrity!, []);
  expect(await origins()).toEqual([from("local:/c", first.integrity!), from("local:/b", OTHER)]);

  await rename(dir, join(root, "aside"));
  await write(dir);
  expect((await origins())[0]).toBeUndefined();
});

test("two agent directories that are one place share the last proof", async () => {
  await mkdir(join(root, ".claude", "skills"), { recursive: true });
  await mkdir(join(root, ".agents"));
  await symlink("../.claude/skills", join(root, ".agents", "skills"));
  const dir = join(root, ".claude", "skills", "demo");
  const alias = join(root, ".agents", "skills", "demo");

  await record([await write(dir), await write(alias)]);

  expect([await stateOf(dir), await stateOf(alias)]).toEqual(["unchanged", "unchanged"]);
});

test("a link that niksi wrote is not proven by another link with the same target", async () => {
  const link = join(root, "demo");
  const wrote = async (): Promise<boolean> =>
    wroteLink("project", await recordOf("project", "demo"), link);
  await symlink("elsewhere", link);
  await record([{ path: link, identity: await identityOf(link) }]);
  expect(await wrote()).toBe(true);
  expect(await stateOf(link)).toBe("not-created");

  await rename(link, join(root, "aside"));
  await symlink("elsewhere", link);
  expect(await wrote()).toBe(false);
});

test("a directory counts as unchanged only with a proof of its content", async () => {
  const dir = join(root, ".claude", "skills", "demo");
  const { identity } = await write(dir);
  await record([{ path: dir, identity }]);

  expect(await stateOf(dir)).toBe("edited");
  expect(await wroteLink("project", await recordOf("project", "demo"), dir)).toBe(false);
});

test.skipIf(process.getuid?.() === 0).each([
  ["a folder that is read-only", "", 0o555],
  ["a folder that can't be read", "", 0o000],
  ["a file that can't be read", "demo.json", 0o000],
])("endProofs throws when the proof stays in %s", async (_, path, mode) => {
  const dir = join(root, ".claude", "skills", "demo");
  await record([await write(dir)]);
  await chmod(join(folder, path), mode);

  const ended = await endProofs("project", "demo").catch((e: Error) => e);
  await chmod(join(folder, path), 0o755);

  expect((ended as Error).message).toContain("installed/demo.json");
  expect(await stateOf(dir)).toBe("unchanged");
});

test("retireProofs deletes a record, and throws for one that it can't see or read", async () => {
  const dir = join(root, ".claude", "skills", "demo");
  await record([await write(dir)]);
  await retireProofs("project", "demo");
  await retireProofs("project", "demo");
  expect(await names()).toEqual([]);

  await plant("demo.json", JSON.stringify({ version: 2 }));
  await expect(retireProofs("project", "demo")).rejects.toThrow("cannot read it");
  await rm(join(folder, "demo.json"));

  await record([await write(dir)]);
  await rename(folder, `${folder}-real`);
  await symlink(`${folder}-real`, folder);
  await expect(retireProofs("project", "demo")).rejects.toThrow("is a symlink");
  expect(existsSync(join(`${folder}-real`, "demo.json"))).toBe(true);
});

test("a scope neither reads, writes, nor forgets the record of the other scope", async () => {
  await plant("demo.json", planted({ scope: "global" }));
  process.env.NIKSI_HOME = join(root, ".niksi");
  try {
    expect(await names()).toEqual([]);
    expect(await names("global")).toEqual(["demo"]);
    await record();
    await endProofs("project", "demo");
    await forgetSkill("project", "demo");
    expect(await readFile(join(folder, "demo.json"), "utf8")).toBe(planted({ scope: "global" }));

    await plant("exported.json", planted({ scope: "global", name: "exported", copyPath: "x" }));
    expect(await names("global")).toEqual(["demo"]);
  } finally {
    process.env.NIKSI_HOME = join(tmp, "niksi-home");
  }
});

test("a file system without birth times gives no proof", async () => {
  const dir = join(root, ".claude", "skills", "demo");
  await record([{ ...(await write(dir)), identity: undefined }]);

  expect(await stateOf(dir)).toBe("not-created");
});

test("the global record sits beside the global canonical copies", async () => {
  await record([], "demo", "global");

  expect(existsSync(join(tmp, "niksi-home", "installed", "demo.json"))).toBe(true);
  expect(existsSync(join(tmp, "niksi-home", ".gitignore"))).toBe(false);
  expect(await names("global")).toEqual(["demo"]);
  expect(await names()).toEqual([]);
});

test.each([
  ["text that is not JSON", "{"],
  ["another version", planted({ version: 2, extra: "unrelated" })],
  ["null", "null"],
  ["an unknown place", planted({ copyPath: 1 })],
])("a record that is %s proves nothing and stays as it is", async (_, text) => {
  await plant("demo.json", text);

  expect(await names()).toEqual([]);
  await record();
  await forgetSkill("project", "demo");

  expect(await readFile(join(folder, "demo.json"), "utf8")).toBe(text);
});

test("readRecord drops a file it can't trust and keeps the others", async () => {
  const integrity = { path: "x", inode: "1", born: "1", integrity: "sha256-x" };
  await plant("good.json", planted({ name: "good" }));
  await plant("escape.json", planted({ name: "../escape" }));
  await plant("other.json", planted({ name: "another" }));
  await plant("integrity.json", planted({ name: "integrity", written: [integrity] }));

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
    await recordSkill("project", "demo", "v2.0.0", COPY, []);
    await forgetSkill("project", "demo");

    expect(await readFile(join(folder, "demo.json"), "utf8")).toBe(planted());
  },
);

test("a dangling .gitignore symlink creates no file where it points", async () => {
  await mkdir(join(root, ".niksi"));
  await symlink(join(tmp, "created-by-niksi"), join(root, ".niksi", ".gitignore"));

  await record();

  expect(existsSync(join(tmp, "created-by-niksi"))).toBe(false);
});
