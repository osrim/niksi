import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { captureEnv } from "../../test-env.ts";
import { cacheSlot, createWorkDir, placeClone } from "./clone-cache.ts";

const REPO = "https://example.com/acme/skills";

let tmp: string;
let repos: string;
const restoreEnv = captureEnv("XDG_CACHE_HOME");

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "niksi-clone-cache-test-"));
  process.env.XDG_CACHE_HOME = tmp;
  repos = join(tmp, "niksi", "repos");
});

afterEach(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const workDirWith = async (content: string): Promise<string> => {
  const work = await createWorkDir(REPO);
  await writeFile(join(work, "clone"), content);
  return work;
};

const addClone = async (content: string): Promise<string> => {
  const { next } = await cacheSlot(REPO);
  expect(await placeClone(await workDirWith(content), next)).toBe(true);
  return next;
};

test("an unfinished clone is never the current one", async () => {
  await workDirWith("partial");
  expect((await cacheSlot(REPO)).current).toBeUndefined();

  const clone = await addClone("first");
  await workDirWith("partial");
  expect((await cacheSlot(REPO)).current).toBe(clone);
});

test("the run that loses the race leaves the winner's clone as it is", async () => {
  const { next } = await cacheSlot(REPO);
  const loser = await workDirWith("loser");
  expect(await placeClone(await workDirWith("winner"), next)).toBe(true);

  expect(await placeClone(loser, next)).toBe(false);

  expect((await cacheSlot(REPO)).current).toBe(next);
  expect(await readFile(join(next, "clone"), "utf8")).toBe("winner");
});

test("the newest replacement is current, past the ninth too", async () => {
  let newest = "";
  for (let count = 0; count < 12; count++) newest = await addClone(String(count));

  const { current } = await cacheSlot(REPO);
  expect(current).toBe(newest);
  expect(await readFile(join(current!, "clone"), "utf8")).toBe("11");
});

test("only a name that niksi gives a clone can be the current one", async () => {
  const clone = await addClone("current");
  const key = basename(clone);
  const unknown = [
    "notes",
    `${key}.0`,
    `${key}.01`,
    `${key}.-1`,
    `${key}.1.5`,
    `${key}.NaN`,
    `${key}.99999999999999999999999`,
    `${key}.new`,
    `${key}.old`,
    `${key.replace(/^./u, "x")}.7`,
  ];
  for (const name of unknown) await mkdir(join(repos, name));

  expect(await cacheSlot(REPO)).toEqual({ current: clone, next: `${clone}.1` });
});
