import { afterEach, beforeEach, expect, test } from "bun:test";
import { LockfileError } from "../core/install/lockfile.ts";
import { RetypeError, usageError } from "../core/usage.ts";
import { captureEnv } from "../test-env.ts";
import { describeError, type ErrorContext } from "./errors.ts";

const restoreEnv = captureEnv("HOME");
beforeEach(() => {
  process.env.HOME = "/home/ada";
});
afterEach(restoreEnv);

const cacError = (message: string): Error =>
  Object.assign(new Error(message), { name: "CACError" });

const option = (rawName: string, ...names: string[]): ErrorContext["options"][number] => ({
  rawName,
  name: names.at(-1)!,
  names,
});

const NOTHING_TYPED = { args: [], values: {} };

const UPDATE: ErrorContext = {
  command: "update",
  options: [
    option("-g, --global", "g", "global"),
    option("--check", "check"),
    option("--json", "json"),
  ],
  ...NOTHING_TYPED,
};

const typedAdd = (args: string[], values: Record<string, unknown> = {}): ErrorContext => ({
  command: "add",
  options: [
    option("-g, --global", "g", "global"),
    option("-p, --project", "p", "project"),
    option("-a, --all", "a", "all"),
    option("--list", "list"),
    option("--agent <id>", "agent"),
    option("--copy", "copy"),
    option("--path <directory>", "path"),
    option("--min-release-age <days>", "minReleaseAge"),
  ],
  args,
  values: { "--": [], ...values },
});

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

test("a usage error points at the help of the command that was run", () => {
  const error = usageError("Pass either -g or -p, not both.");

  expect(describeError(error, { command: "list", options: [], ...NOTHING_TYPED })).toEqual({
    message: "Pass either -g or -p, not both.\nSee `nik list --help`.",
    exitCode: 2,
  });
  expect(
    describeError(error, { command: undefined, options: [], ...NOTHING_TYPED }).message,
  ).toEndWith("\nSee `nik --help`.");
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

const skillOption = (args: string[], values: Record<string, unknown> = {}): string =>
  describeError(cacError("Unknown option `--skill`"), typedAdd(args, { skill: true, ...values }))
    .message;

test("add --skill names the command to type instead, with the other words of the run", () => {
  expect(
    describeError(
      cacError("Unknown option `--skill`"),
      typedAdd(["mattpocock/skills", "tdd"], { skill: true }),
    ),
  ).toEqual({
    message:
      "nik has no `--skill`. Name the skill after the repository:\n  nik add mattpocock/skills tdd",
    exitCode: 2,
  });

  const flags = {
    p: true,
    project: true,
    agent: ["claude", "kiro"],
    copy: true,
    path: "my skills",
    minReleaseAge: 0,
  };
  expect(skillOption(["o/r", "tdd"], flags)).toEndWith(
    "\n  nik add o/r tdd -p --agent claude --agent kiro --copy --path 'my skills' --min-release-age 0",
  );
});

test("add names every skill given to --skill and -s, after the source and before the flags", () => {
  const wanted = "nik has no `--skill`. Name the skills after the repository:\n  nik add o/r a b";
  expect(skillOption(["o/r", "a", "b"], { skill: [true, true] })).toBe(wanted);
  expect(skillOption(["o/r"], { skill: ["a", "b"] })).toBe(wanted);
  expect(skillOption(["a", "o/r", "b"])).toBe(wanted);
  expect(
    describeError(
      cacError("Unknown option `-s`"),
      typedAdd(["o/r", "a", "-b"], { s: true, g: true, global: true }),
    ).message,
  ).toBe("nik has no `-s`. Name the skills after the repository:\n  nik add o/r -g -- a -b");
});

test("add --skill '*' names --all, which selects every skill", () => {
  const every = "nik has no `--skill`. Use `--all` for every skill:\n  nik add o/r --all";
  expect(skillOption(["o/r", "*"])).toBe(every);
  expect(skillOption(["*", "o/r"])).toBe(every);
  expect(skillOption(["o/r"], { skill: "*" })).toBe(every);
  expect(skillOption(["o/r", "*"], { p: true, project: true })).toBe(`${every} -p`);
});

test("--skill gets the usual message when no command can be named for it", () => {
  const usual = "Unknown option `--skill`\nSee `nik add --help`.";
  expect(skillOption([])).toBe(usual);
  expect(skillOption(["tdd"])).toBe(usual);
  expect(skillOption(["o/r"])).toBe(usual);
  expect(skillOption(["o/r", "tdd"], { fullDepth: true })).toBe(usual);
  // In npx skills, -a names an agent. In nik, it selects every skill.
  expect(skillOption(["o/r", "tdd", "claude-code"], { a: true, all: true })).toBe(usual);
  expect(skillOption(["o/r", "tdd"], { list: true })).toBe(usual);
  expect(
    describeError(cacError("Unknown option `--skill`"), {
      ...UPDATE,
      args: ["o/r", "tdd"],
      values: { skill: true },
    }).message,
  ).toBe("Unknown option `--skill`\nSee `nik update --help`.");
});

test("a source in another form prints the command to type, with the names and flags of the run", () => {
  const error = new RetypeError("tdd looks like a skill name. Name its repository too:", {
    coordinate: "owner/repo",
    names: ["tdd"],
  });

  expect(describeError(error, typedAdd(["tdd"]))).toEqual({
    message: "tdd looks like a skill name. Name its repository too:\n  nik add owner/repo tdd",
    exitCode: 1,
  });
  expect(
    describeError(error, typedAdd(["tdd", "pdf"], { g: true, global: true })).message,
  ).toEndWith("\n  nik add owner/repo tdd pdf -g");
  // --list takes no names.
  expect(describeError(error, typedAdd(["tdd"], { list: true })).message).toEndWith(
    "\n  nik add owner/repo --list",
  );
});
