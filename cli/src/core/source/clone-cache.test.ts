import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { captureEnv } from "../../test-env.ts";
import { cacheSlot, createWorkDir, placeClone, sweepClones } from "./clone-cache.ts";

const REPO = "https://example.com/acme/skills";
const DAY_MS = 24 * 60 * 60 * 1000;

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

const age = async (dir: string, days: number): Promise<void> => {
  const then = new Date(Date.now() - days * DAY_MS);
  await utimes(dir, then, then);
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

test("a replaced clone is deleted 2 weeks after its replacement, whatever its own age", async () => {
  const replaced = await addClone("replaced");
  await age(replaced, 100);
  const current = await addClone("current");

  await age(current, 13);
  await sweepClones();
  expect((await readdir(repos)).toSorted()).toEqual([basename(replaced), basename(current)]);

  await age(current, 15);
  await sweepClones();
  expect(await readdir(repos)).toEqual([basename(current)]);
});

test("a recent replacement does not keep the clones that were replaced long before it", async () => {
  await addClone("first");
  const second = await addClone("second");
  await age(second, 15);
  const third = await addClone("third");

  await sweepClones();

  expect((await readdir(repos)).toSorted()).toEqual([basename(second), basename(third)]);
});

test("an interrupted clone is deleted after 2 weeks, and a clone in progress is kept", async () => {
  await age(await workDirWith("interrupted"), 15);
  const inProgress = await workDirWith("in progress");

  await sweepClones();

  expect(await readdir(repos)).toEqual([basename(inProgress)]);
});

test("an unfinished clone of an older niksi is deleted after 2 weeks", async () => {
  const current = await addClone("current");
  await mkdir(`${current}.new`);
  await age(`${current}.new`, 15);

  await sweepClones();

  expect(await readdir(repos)).toEqual([basename(current)]);
});

test("a sweep accepts a missing cache", async () => {
  await sweepClones();
  expect(await readdir(tmp)).toEqual([]);
});

test("a sweep leaves every name that niksi does not create", async () => {
  const key = basename(await addClone("current"));
  const unknown = [
    "notes",
    `${key}.0`,
    `${key}.01`,
    `${key}.99999999999999999999999`,
    `${key}.new-backup-not-niksi`,
    `${key}.new-`,
    `${key}.newer`,
    `${key}.old`,
  ];
  for (const name of unknown) await mkdir(join(repos, name));
  for (const name of [key, ...unknown]) await age(join(repos, name), 15);

  await sweepClones();

  expect((await readdir(repos)).toSorted()).toEqual([key, ...unknown].toSorted());
  expect((await cacheSlot(REPO)).current).toBe(join(repos, key));
});
