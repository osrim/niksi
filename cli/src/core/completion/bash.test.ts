import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bashScript } from "./bash.ts";
import { bashCompleter, fixtureSpec, stubNik } from "./test-fixture.ts";

let tmp: string;
let stub: { bin: string; argsFile: string };
let script: string;

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "nik-bash-"));
  stub = await stubNik(tmp);
  script = join(tmp, "nik.bash");
  await writeFile(script, bashScript(fixtureSpec));
  await mkdir(join(tmp, "skills-dir"));
  await writeFile(join(tmp, "skills-file"), "");
  complete = bashCompleter(script, {
    cwd: tmp,
    env: { ...process.env, PATH: `${stub.bin}:${process.env.PATH}` },
  });
});

afterAll(() => rm(tmp, { recursive: true, force: true }));

let complete: (...words: string[]) => Promise<string[]>;

test("completes command names and root flags", async () => {
  expect(await complete("")).toEqual(["add", "remove", "uninstall", "completion", "prune", "help"]);
  expect(await complete("r")).toEqual(["remove"]);
  expect(await complete("pr")).toEqual(["prune"]);
  expect(await complete("--v")).toEqual(["--version"]);
});

test("completes a command's flags, including help", async () => {
  expect(await complete("add", "--")).toEqual([
    "--global",
    "--agent",
    "--path",
    "--report",
    "--min-release-age",
    "--help",
  ]);
  expect(await complete("rm", "-")).toEqual(["-g", "--global", "-h", "--help"]);
});

test("completes agent ids after --agent and paths after a file flag", async () => {
  expect(await complete("add", "x", "--agent", "qw")).toEqual(["qwen"]);
  expect(await complete("add", "x", "--path", "skills-")).toEqual(["skills-dir"]);
  expect((await complete("add", "x", "--report", "skills-")).toSorted()).toEqual([
    "skills-dir",
    "skills-file",
  ]);
  expect(await complete("add", "x", "--min-release-age", "skills-")).toEqual([]);
});

test("reads the flag before an equals sign, which Bash splits into its own word", async () => {
  expect(await complete("add", "x", "--min-release-age", "=", "skills-")).toEqual([]);
  expect(await complete("add", "x", "--path", "=", "skills-")).toEqual(["skills-dir"]);
  expect(await complete("add", "x", "--agent", "=", "qw")).toEqual(["qwen"]);
});

test("asks nik for skill names with the canonical command and the words typed after it", async () => {
  expect(await complete("rm", "-g", "grilling", "")).toEqual([
    "grilling",
    "tdd",
    "the\\ writing\\ whip",
  ]);
  expect((await readFile(stub.argsFile, "utf8")).split("\n")).toEqual([
    "__complete-skills",
    "remove",
    "-g",
    "grilling",
    "",
  ]);
  expect(await complete("remove", "t")).toEqual(["tdd", "the\\ writing\\ whip"]);
  expect(await complete("remove", "the\\ w")).toEqual(["the\\ writing\\ whip"]);
});

test("passes a scope flag typed before the command to the skills helper", async () => {
  await complete("-g", "rm", "");
  expect((await readFile(stub.argsFile, "utf8")).split("\n")).toEqual([
    "__complete-skills",
    "remove",
    "-g",
    "",
  ]);
});

test("completes shells, files for a coordinate, and nothing where no argument fits", async () => {
  expect(await complete("completion", "")).toEqual(["bash", "zsh", "fish"]);
  expect((await complete("add", "skills-")).toSorted()).toEqual(["skills-dir", "skills-file"]);
  expect(await complete("prune", "")).toEqual([]);
});

test("completes skill names after a spelled-out alias, and command names after help", async () => {
  expect(await complete("uninstall", "gr")).toEqual(["grilling"]);
  expect((await readFile(stub.argsFile, "utf8")).split("\n")).toEqual([
    "__complete-skills",
    "remove",
    "",
  ]);
  expect(await complete("help", "un")).toEqual(["uninstall"]);
  expect(await complete("-h", "help", "un")).toEqual(["uninstall"]);
});

test("offers one argument to help and completion, which take one", async () => {
  expect(await complete("help", "add", "un")).toEqual([]);
  expect(await complete("completion", "bash", "z")).toEqual([]);
  expect(await complete("help", "add", "--h")).toEqual(["--help"]);
});
