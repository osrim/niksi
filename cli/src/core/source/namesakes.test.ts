import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { commitAll, initRepo, makeSkill, tagHead } from "../../test-cli.ts";
import { captureEnv } from "../../test-env.ts";
import type { InstalledSkill } from "../install/destination.ts";
import { sourceFor } from "./index.ts";
import { namesakeFinder, type Namesakes } from "./namesakes.ts";
import type { Revision } from "./revision.ts";

const restoreEnv = captureEnv("HOME", "XDG_CACHE_HOME");
let tmp: string;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-namesakes-test-")));
  process.env.HOME = tmp;
  process.env.XDG_CACHE_HOME = join(tmp, "cache");
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const find = (
  entry: Partial<InstalledSkill> & { source: string },
  upstream: Revision = { track: "auto" },
): Promise<Namesakes> => {
  const skill: InstalledSkill = {
    name: "deploy",
    path: "skills/deploy",
    integrity: "sha256-x",
    track: "auto",
    ...entry,
  };
  return namesakeFinder()(skill, sourceFor(skill.source), upstream);
};

const makeRepo = async (name: string, ...dirs: string[]): Promise<string> => {
  const repo = join(tmp, name);
  for (const dir of dirs) await makeSkill(join(repo, dir), "deploy");
  await makeSkill(join(repo, "ops"), "other");
  await initRepo(repo);
  return repo;
};

test("finds every skill with the name, and neither other names nor the recorded path", async () => {
  const repo = await makeRepo("found", "infra", "ops", "web");
  await commitAll(repo, "one");

  const found = await find({ source: pathToFileURL(repo).href, path: "web/deploy" });

  expect(found).toEqual({ paths: ["infra/deploy", "ops/deploy"] });
});

test("reads the name from SKILL.md, not from the directory", async () => {
  const repo = await makeRepo("named");
  await mkdir(join(repo, "ops", "ship"));
  await writeFile(join(repo, "ops", "ship", "SKILL.md"), "---\nname: deploy\n---\n");
  await makeSkill(join(repo, "ops"), "deploy");
  await writeFile(join(repo, "ops", "deploy", "SKILL.md"), "---\nname: renamed\n---\n");
  await commitAll(repo, "one");

  expect(await find({ source: pathToFileURL(repo).href })).toEqual({ paths: ["ops/ship"] });
});

test("leaves out a skill that the revision `nik add` opens does not have", async () => {
  const repo = await makeRepo("untagged");
  await commitAll(repo, "one");
  await tagHead(repo, "v1.0.0");
  await makeSkill(join(repo, "ops"), "deploy");
  await commitAll(repo, "two");

  expect(await find({ source: pathToFileURL(repo).href })).toEqual({ paths: [] });
});

test("a pinned skill searches the revision it would move to, and names its ref", async () => {
  const repo = await makeRepo("pinned", "ops");
  const commit = await commitAll(repo, "one");
  await tagHead(repo, "v1.0.0");
  const source = pathToFileURL(repo).href;
  const pin = { source, track: "pin" as const };

  expect(await find(pin, { track: "pin", commit, pinnedAs: "v1.0.0" })).toEqual({
    paths: ["ops/deploy"],
    ref: "v1.0.0",
  });
  expect(await find(pin, { track: "pin", commit })).toEqual({ paths: ["ops/deploy"], ref: commit });
});

test("a local source is searched below its discovery root, and never without one", async () => {
  const dir = join(tmp, "local");
  await makeSkill(join(dir, "team", "ops"), "deploy");
  await makeSkill(join(dir, "elsewhere"), "deploy");
  const root = join(dir, "team").slice(1);

  expect(await find({ source: "local:/", root, path: `${root}/deploy` })).toEqual({
    paths: [`${root}/ops/deploy`],
  });
  expect(await find({ source: "local:/", path: `${root}/deploy` })).toEqual({ paths: [] });
});

test("a search that fails finds nothing", async () => {
  expect(await find({ source: "local:/", root: join(tmp, "missing").slice(1) })).toEqual({
    paths: [],
  });
});
