import { afterEach, beforeEach, expect, test } from "bun:test";
import { LockfileConflictError, LockfileError } from "../core/install/lockfile.ts";
import { usageError } from "../core/usage.ts";
import { captureEnv } from "../test-env.ts";
import { describeError } from "./errors.ts";

const restoreEnv = captureEnv("HOME");
beforeEach(() => {
  process.env.HOME = "/home/ada";
});
afterEach(restoreEnv);

const cacError = (message: string): Error =>
  Object.assign(new Error(message), { name: "CACError" });

const UPDATE = { command: "update", options: ["--global", "--check", "--json"] };

test("a lockfile entry error shortens the path and names a remedy for the entry", () => {
  const error = new LockfileError(
    "/home/ada/p/niksi-lock.json",
    "demo",
    'unknown track "nope", expected auto or pin',
  );

  expect(describeError(error, UPDATE)).toEqual({
    message: [
      '~/p/niksi-lock.json: demo: unknown track "nope", expected auto or pin',
      "Fix the entry by hand, or delete it and add the skill again.",
    ].join("\n"),
    exitCode: 1,
  });
});

test("a tab or newline in an entry name or a path stays on the first row", () => {
  const error = new LockfileError("/srv/a\nb/niksi-lock.json", "de\tmo\nx", "missing integrity");

  expect(describeError(error, UPDATE).message).toBe(
    "/srv/a^Jb/niksi-lock.json: de^Imo^Jx: missing integrity\nFix the entry by hand, or delete it and add the skill again.",
  );
});

test("a lockfile error about the whole file names a remedy for the file", () => {
  const error = new LockfileError("/srv/niksi-lock.json", undefined, "missing lockfileVersion");

  expect(describeError(error, UPDATE).message).toBe(
    "/srv/niksi-lock.json: missing lockfileVersion\nFix the file by hand, or restore it from version control.",
  );
});

test("a lockfile with a merge conflict says how to resolve it", () => {
  const error = new LockfileConflictError("/home/ada/p/niksi-lock.json");

  expect(describeError(error, UPDATE)).toEqual({
    message: [
      "~/p/niksi-lock.json: has merge conflict markers from Git",
      "Keep each skill from both sides once, as a complete entry. Remove the marker lines, then run `nik install`.",
    ].join("\n"),
    exitCode: 1,
  });
});

test("a usage error points at the help of the command that was run", () => {
  const error = usageError("Pass either -g or -p, not both.");

  expect(describeError(error, { command: "list", options: [] })).toEqual({
    message: "Pass either -g or -p, not both.\nSee `nik list --help`.",
    exitCode: 2,
  });
  expect(describeError(error, { command: undefined, options: [] }).message).toEndWith(
    "\nSee `nik --help`.",
  );
});

test("a usage error with its own remedy prints that remedy instead of the help", () => {
  const error = usageError("niksi.json: unknown key policy.source", "Read the docs.");

  expect(describeError(error, UPDATE).message).toBe(
    "niksi.json: unknown key policy.source\nRead the docs.",
  );
});

test("an unknown option suggests the nearest option of the command", () => {
  expect(describeError(cacError("Unknown option `--chek`"), UPDATE)).toEqual({
    message: "Unknown option `--chek`\nDid you mean `--check`? See `nik update --help`.",
    exitCode: 2,
  });
  expect(describeError(cacError("Unknown option `--frobnicate`"), UPDATE).message).toBe(
    "Unknown option `--frobnicate`\nSee `nik update --help`.",
  );
  expect(describeError(cacError("Unknown option `-x`"), UPDATE).message).toBe(
    "Unknown option `-x`\nSee `nik update --help`.",
  );
});

test("an unexpected error keeps its message and exits 1", () => {
  expect(describeError(new Error("boom"), UPDATE)).toEqual({ message: "Error: boom", exitCode: 1 });
  expect(describeError("boom", UPDATE)).toEqual({ message: "Error: boom", exitCode: 1 });
});
