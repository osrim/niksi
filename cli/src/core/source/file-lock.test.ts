import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sharedLock, tryExclusiveLock } from "./file-lock.ts";

let tmp: string;

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "niksi-file-lock-test-"));
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

test("runs share a lock, and an exclusive lock needs all of them gone", async () => {
  const path = join(tmp, "shared");
  const first = await sharedLock(path);
  const second = await sharedLock(path);

  expect(tryExclusiveLock(path)).toBeNull();
  first[Symbol.dispose]();
  expect(tryExclusiveLock(path)).toBeNull();
  second[Symbol.dispose]();

  using exclusive = tryExclusiveLock(path);
  expect(exclusive).not.toBeNull();
});

test("a shared lock waits for the exclusive one", async () => {
  const path = join(tmp, "waits");
  const exclusive = tryExclusiveLock(path)!;
  let shared = false;
  const waiting = sharedLock(path).then((held) => {
    shared = true;
    return held;
  });

  await Bun.sleep(200);
  expect(shared).toBe(false);

  exclusive[Symbol.dispose]();
  using held = await waiting;
  expect(held).toBeDefined();
});

test("a lock ends with its process, even after kill -9", async () => {
  const path = join(tmp, "killed");
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `const { sharedLock } = await import(${JSON.stringify(join(import.meta.dir, "file-lock.ts"))});
      globalThis.held = await sharedLock(${JSON.stringify(path)});
      console.log("held");
      await Bun.sleep(30_000);`,
    ],
    { stdout: "pipe", stderr: "inherit" },
  );
  await child.stdout.getReader().read();
  expect(tryExclusiveLock(path)).toBeNull();

  child.kill("SIGKILL");
  await child.exited;

  using exclusive = tryExclusiveLock(path);
  expect(exclusive).not.toBeNull();
});

test("a path that cannot hold a lock is an error, not a busy lock", async () => {
  const path = join(tmp, "missing", "lock");
  expect(() => tryExclusiveLock(path)).toThrow();
  await expect(sharedLock(path)).rejects.toThrow();
});
