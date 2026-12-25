import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join, win32 } from "node:path";
import { tmpdir } from "node:os";
import {
  identityOf,
  isInside,
  present,
  realpathOrNearest,
  relativeInside,
  sameIdentity,
} from "./target.ts";

let tmp: string;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-target-test-")));
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

test("isInside accepts the root and its descendants only", () => {
  expect(isInside("/a/b", "/a/b")).toBe(true);
  expect(isInside("/a/b/c/d", "/a/b")).toBe(true);
  expect(isInside("/a/bc", "/a/b")).toBe(false);
  expect(isInside("/a", "/a/b")).toBe(false);
  expect(isInside("/x/y", "/a/b")).toBe(false);
  expect(isInside("/a/b", "/")).toBe(true);
});

test("relativeInside normalizes Windows descendants and rejects another drive", () => {
  expect(relativeInside("C:\\project\\custom-directory", "C:\\project", win32)).toBe(
    "custom-directory",
  );
  expect(relativeInside("D:\\outside", "C:\\project", win32)).toBeUndefined();
});

test("realpathOrNearest resolves the deepest existing ancestor and keeps the rest", async () => {
  await mkdir(join(tmp, "real"), { recursive: true });
  await symlink(join(tmp, "real"), join(tmp, "alias"));
  expect(await realpathOrNearest(join(tmp, "alias", "new", "child"))).toBe(
    join(tmp, "real", "new", "child"),
  );
  expect(present(join(tmp, "alias"))).toBe(true);
  expect(present(join(tmp, "alias", "new"))).toBe(false);
});

test("an identity survives a rename and a write, and no other directory has it", async () => {
  const dir = join(tmp, "identity");
  await mkdir(dir);
  const before = (await identityOf(dir))!;

  await writeFile(join(dir, "SKILL.md"), "x\n");
  await rename(dir, join(tmp, "moved"));
  await mkdir(dir);

  expect(sameIdentity(before, await identityOf(join(tmp, "moved")))).toBe(true);
  expect(sameIdentity(before, await identityOf(dir))).toBe(false);
  expect(sameIdentity(before, { ...before, born: "1" })).toBe(false);
  expect(await identityOf(join(tmp, "absent"))).toBeUndefined();
});
