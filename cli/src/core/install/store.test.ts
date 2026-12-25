import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import {
  deleteCandidate,
  entryMatches,
  IntegrityError,
  materialize,
  prunePlan,
  storedFiles,
  storeEntryPath,
  storeHolds,
} from "./store.ts";
import { storeDir } from "../paths.ts";
import type { SkillFile } from "../skill/files.ts";
import { captureEnv } from "../../test-env.ts";

const restoreEnv = captureEnv("NIKSI_HOME");
let tmp: string;

const SOURCE = "https://github.com/o/r";
const OTHER = "https://github.com/o/other";

const files = (text: string): SkillFile[] => [
  { path: "SKILL.md", content: Buffer.from(text), mode: "100644" },
  { path: "scripts/run.sh", content: Buffer.from(`echo ${text}`), mode: "100755" },
];

const store = async (source: string, name: string, text: string): Promise<string> =>
  (await materialize(source, name, files(text))).entry;

const pruneAll = async (kept: Set<string>): Promise<void> => {
  for (const candidate of await prunePlan(kept)) await deleteCandidate(candidate);
};

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "niksi-store-test-"));
});

beforeEach(() => {
  process.env.NIKSI_HOME = join(tmp, `home-${Math.random().toString(36).slice(2)}`);
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

test("plan lists unrecorded entries with their sizes and delete keeps recorded ones", async () => {
  const keptA = await store(SOURCE, "a", "a\n");
  const keptB = await store(OTHER, "b", "b\n");
  const oldA = await store(SOURCE, "a", "a-old\n");
  const oldC = await store(SOURCE, "c", "c\n");
  const oldD = await store(OTHER, "d", "d\n");

  const plan = await prunePlan(new Set([keptA, keptB]));

  expect(plan.map((candidate) => candidate.path).toSorted()).toEqual([oldA, oldC, oldD].toSorted());
  const bytes = new Map(plan.map((candidate) => [candidate.path, candidate.bytes]));
  // "a-old\n" is 6 bytes in SKILL.md plus "echo a-old\n" is 11 bytes in scripts/run.sh.
  expect(bytes.get(oldA)).toBe(17);
  expect(bytes.get(oldC)).toBe(2 + 7);

  await pruneAll(new Set([keptA, keptB]));

  expect(existsSync(keptA)).toBe(true);
  expect(existsSync(keptB)).toBe(true);
  expect(existsSync(oldA)).toBe(false);
  expect(existsSync(oldC)).toBe(false);
  expect(existsSync(oldD)).toBe(false);
});

test("a leftover temporary directory is planned and deleted", async () => {
  const kept = await store(SOURCE, "a", "a\n");
  const leftover = join(storeDir(), "github.com_o_r", "a.tmp-Xb12Q9");
  await mkdir(leftover, { recursive: true });
  await writeFile(join(leftover, "SKILL.md"), "partial");

  const plan = await prunePlan(new Set([kept]));

  expect(plan).toEqual([{ path: leftover, bytes: 7 }]);

  await pruneAll(new Set([kept]));
  expect(existsSync(leftover)).toBe(false);
  expect(existsSync(kept)).toBe(true);
});

test("a symlink in an entry counts its target's length, not the file it points to", async () => {
  const kept = await store(SOURCE, "a", "a\n");
  const leftover = join(storeDir(), "github.com_o_r", "b.tmp");
  await mkdir(leftover, { recursive: true });
  await writeFile(join(leftover, "big.md"), "x".repeat(100));
  await symlink("big.md", join(leftover, "SKILL.md"));

  expect(await prunePlan(new Set([kept]))).toEqual([{ path: leftover, bytes: 100 + 6 }]);
});

test("an emptied source directory is removed and one that keeps an entry remains", async () => {
  const kept = await store(SOURCE, "a", "a\n");
  await store(SOURCE, "a", "a-old\n");
  await store(OTHER, "b", "b\n");

  await pruneAll(new Set([kept]));

  expect(existsSync(join(storeDir(), "github.com_o_other"))).toBe(false);
  expect(await readdir(join(storeDir(), "github.com_o_r"))).toEqual([basename(kept)]);
});

test("an empty or missing store gives an empty plan", async () => {
  expect(await prunePlan(new Set())).toEqual([]);
  await mkdir(storeDir(), { recursive: true });
  expect(await prunePlan(new Set())).toEqual([]);
});

test("a symlink inside the store is unlinked and its target is untouched", async () => {
  const kept = await store(SOURCE, "a", "a\n");
  const outside = join(tmp, `outside-${Math.random().toString(36).slice(2)}`);
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "keep.txt"), "important");
  const inSource = join(storeDir(), "github.com_o_r", "escape");
  const atRoot = join(storeDir(), "escape-root");
  await symlink(outside, inSource);
  await symlink(outside, atRoot);

  const plan = await prunePlan(new Set([kept]));
  expect(plan.map((candidate) => candidate.path).toSorted()).toEqual([inSource, atRoot].toSorted());

  await pruneAll(new Set([kept]));

  expect((await lstat(inSource).catch(() => null)) === null).toBe(true);
  expect((await lstat(atRoot).catch(() => null)) === null).toBe(true);
  expect(existsSync(join(outside, "keep.txt"))).toBe(true);
  expect(existsSync(kept)).toBe(true);
});

test("delete refuses a candidate whose parent resolves outside the store", async () => {
  const outside = join(tmp, `outside-${Math.random().toString(36).slice(2)}`);
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "victim.txt"), "keep me");
  await mkdir(storeDir(), { recursive: true });
  // A source directory swapped for a symlink out of the store, racing the plan.
  await symlink(outside, join(storeDir(), "github.com_evil"));
  const candidate = { path: join(storeDir(), "github.com_evil", "victim.txt"), bytes: 0 };

  await expect(deleteCandidate(candidate)).rejects.toThrow();
  expect(existsSync(join(outside, "victim.txt"))).toBe(true);
});

test("an entry path is the source key, the skill name, and 12 hex digits of the integrity", () => {
  const integrity = `sha256-${Buffer.from("0123456789abcdef", "hex").toString("base64")}`;
  expect(storeEntryPath(SOURCE, "demo", integrity)).toBe(
    join(storeDir(), "github.com_o_r", "demo@0123456789ab"),
  );
  expect(storeEntryPath("local:./skills/demo", "demo", integrity)).toBe(
    join(storeDir(), "local_._skills_demo", "demo@0123456789ab"),
  );
  expect(() => storeEntryPath(SOURCE, "../demo", integrity)).toThrow(
    'invalid skill name "../demo"',
  );
});

test("materialize stores files once and reuses a matching entry", async () => {
  const first = await materialize(SOURCE, "demo", files("v1"));
  expect(first.entry).toBe(storeEntryPath(SOURCE, "demo", first.integrity));
  expect(first.restored).toBe(false);
  expect(await entryMatches(first.entry, first.integrity)).toBe(true);

  const again = await materialize(SOURCE, "demo", files("v1"), first.integrity);
  expect(again).toEqual(first);
  expect((await lstat(join(again.entry, "scripts", "run.sh"))).mode & 0o111).not.toBe(0);
});

test("concurrent materialize calls for one skill each finish and leave one entry", async () => {
  const written = await Promise.all([
    materialize(SOURCE, "demo", files("v1")),
    materialize(SOURCE, "demo", files("v1")),
    materialize(SOURCE, "demo", files("v2")),
    materialize(SOURCE, "demo", files("v2")),
  ]);

  const entries = [...new Set(written.map((stored) => stored.entry))];
  expect(entries).toHaveLength(2);
  for (const stored of written)
    expect(await entryMatches(stored.entry, stored.integrity)).toBe(true);
  expect((await readdir(join(storeDir(), "github.com_o_r"))).toSorted()).toEqual(
    entries.map((entry) => basename(entry)).toSorted(),
  );
});

test("materialize restores an entry whose files were edited", async () => {
  const { entry, integrity } = await materialize(SOURCE, "demo", files("v1"));
  await writeFile(join(entry, "SKILL.md"), "edited");
  expect(await entryMatches(entry, integrity)).toBe(false);

  const restored = await materialize(SOURCE, "demo", files("v1"));

  expect(restored).toEqual({ entry, integrity, restored: true });
  expect(await entryMatches(entry, integrity)).toBe(true);
});

test("concurrent materialize calls each restore an edited entry and finish", async () => {
  const { entry, integrity } = await materialize(SOURCE, "demo", files("v1"));
  await writeFile(join(entry, "SKILL.md"), "edited");

  const written = await Promise.allSettled(
    Array.from({ length: 16 }, () => materialize(SOURCE, "demo", files("v1"))),
  );

  expect(written.filter((result) => result.status === "rejected")).toEqual([]);
  expect(await entryMatches(entry, integrity)).toBe(true);
  expect(await readdir(join(storeDir(), "github.com_o_r"))).toEqual([basename(entry)]);
});

test("materialize removes its temporary directory when writing fails", async () => {
  const clash: SkillFile[] = [
    { path: "SKILL.md", content: Buffer.from("a"), mode: "100644" },
    { path: "SKILL.md/inner", content: Buffer.from("b"), mode: "100644" },
  ];

  await expect(materialize(SOURCE, "demo", clash)).rejects.toThrow();

  expect(await readdir(join(storeDir(), "github.com_o_r"))).toEqual([]);
});

test("materialize rejects files that do not match the expected integrity and keeps nothing", async () => {
  const expected = (await materialize(OTHER, "demo", files("v1"))).integrity;

  const mismatch = materialize(SOURCE, "demo", files("v2"), expected);

  await expect(mismatch).rejects.toBeInstanceOf(IntegrityError);
  await expect(mismatch).rejects.toMatchObject({ expected });
  expect(existsSync(storeEntryPath(SOURCE, "demo", expected))).toBe(false);
  expect(await readdir(join(storeDir(), "github.com_o_r"))).toEqual([]);
});

test("storedFiles reads an entry back and finds nothing for a missing one", async () => {
  const { integrity } = await materialize(SOURCE, "demo", files("v1"));

  expect(await storedFiles(SOURCE, "demo", integrity)).toEqual(files("v1"));
  expect(await storedFiles(OTHER, "demo", integrity)).toEqual([]);
});

test("the store holds an entry only while its files match the integrity", async () => {
  const entry = await store(SOURCE, "held", "held");
  const { integrity } = await materialize(SOURCE, "held", files("held"));
  expect(await storeHolds(SOURCE, "held", integrity)).toBeTrue();
  expect(await storeHolds(OTHER, "held", integrity)).toBeFalse();
  await writeFile(join(entry, "SKILL.md"), "edited");
  expect(await storeHolds(SOURCE, "held", integrity)).toBeFalse();
});
