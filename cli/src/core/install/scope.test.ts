import { expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureEnv } from "../../test-env.ts";
import { USAGE_ERROR } from "../usage.ts";
import { otherScope, resolveScope, scopeFlag } from "./scope.ts";

const quiet = (): void => {};

test("each flag alone picks its scope", () => {
  expect(resolveScope({ global: true }, quiet)).toBe("global");
  expect(resolveScope({ project: true }, quiet)).toBe("project");
});

test("both flags together are a usage error", () => {
  try {
    resolveScope({ global: true, project: true }, quiet);
    expect.unreachable();
  } catch (e) {
    expect((e as Error).message).toBe("Pass either -g or -p, not both.");
    expect((e as Error).name).toBe(USAGE_ERROR);
  }
});

test("no flag leaves the scope unresolved", () => {
  expect(resolveScope({}, quiet)).toBeNull();
});

test("the global flag adds -g to a suggested command", () => {
  expect(scopeFlag("global")).toBe(" -g");
  expect(scopeFlag("project")).toBe("");
});

test("from the home directory, a suggested project command adds -p", async () => {
  const restoreEnv = captureEnv("HOME");
  const home = await realpath(await mkdtemp(join(tmpdir(), "niksi-scope-home-")));
  const previous = process.cwd();
  process.env.HOME = home;
  process.chdir(home);
  try {
    expect(scopeFlag("project")).toBe(" -p");
    expect(scopeFlag("global")).toBe(" -g");
  } finally {
    process.chdir(previous);
    restoreEnv();
    await rm(home, { recursive: true, force: true });
  }
});

test("each scope names the other", () => {
  expect(otherScope("global")).toBe("project");
  expect(otherScope("project")).toBe("global");
});
