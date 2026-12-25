import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { cliRunner, makeSkill, type RunCli } from "../test-cli.ts";
import { captureEnv } from "../test-env.ts";

let tmp: string;
let root: string;
let runCli: RunCli;
const restoreEnv = captureEnv("HOME", "NIKSI_HOME");

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-usage-cli-test-")));
  process.env.HOME = tmp;
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  runCli = cliRunner(tmp);
  root = join(tmp, "project");
  await mkdir(join(root, ".git"), { recursive: true });
  await makeSkill(join(root, "skills"), "demo");
  await makeSkill(join(root, "skills"), "other");
  for (const name of ["demo", "other"]) {
    const added = await runCli(root, "add", `./skills/${name}`, "-p", "--agent", "claude", "-y");
    expect(added.exitCode).toBe(0);
  }
});

const expectFrameClosed = (stdout: string): void => {
  expect(stdout).toContain("┌");
  expect(stdout.split("└").length).toBe(stdout.split("┌").length);
};

const freshProject = async (name: string): Promise<string> => {
  const dir = join(tmp, name);
  await mkdir(join(dir, ".git"), { recursive: true });
  return dir;
};

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

test("--version prints the version, platform, and Bun version", async () => {
  const result = await runCli(root, "--version");

  expect(result.exitCode).toBe(0);
  expect(result.stdout.trim()).toBe(
    `nik/${pkg.version} ${process.platform}-${process.arch} bun-v${Bun.version}`,
  );
});

test("-v after a command still prints the version, and --verbose is in the command help", async () => {
  const version = await runCli(root, "add", "-v");
  expect(version.exitCode).toBe(0);
  expect(version.stdout.trim()).toStartWith(`nik/${pkg.version} `);

  for (const command of ["add", "adopt", "update", "audit"]) {
    const help = await runCli(root, command, "--help");
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("--verbose");
  }
});

test("--help lists every command", async () => {
  const result = await runCli(root, "--help");

  expect(result.exitCode).toBe(0);
  for (const command of [
    "add",
    "install",
    "update",
    "remove",
    "list",
    "audit",
    "disable",
    "enable",
    "prune",
  ]) {
    expect(result.stdout).toMatch(new RegExp(`^\\s+${command}\\b`, "mu"));
  }
});

test.each([
  {
    args: ["isntall"],
    message: "Unknown command: isntall\nDid you mean `nik install`?",
  },
  {
    args: ["frobnicate"],
    message: "Unknown command: frobnicate\nRun `nik --help` for the command list.",
  },
  {
    args: ["list", "-g", "-p"],
    message: "Pass either -g or -p, not both.\nSee `nik list --help`.",
  },
  {
    args: ["add", "./skills/demo", "-p", "--agent", "nope", "-y"],
    message: "Unknown agent: nope",
  },
  { args: ["install", "--agent", "nope", "-y"], message: "Unknown agent: nope" },
  { args: ["enable", "demo", "--agent", "nope", "-y"], message: "Unknown agent: nope" },
  {
    args: ["add", "./skills/demo", "-p", "--agent", ",", "-y"],
    message: "--agent needs at least one agent.",
  },
  { args: ["install", "--agent", ",", "-y"], message: "--agent needs at least one agent." },
  { args: ["enable", "demo", "--agent", ",", "-y"], message: "--agent needs at least one agent." },
  { args: ["install", "demo"], message: "nik install takes no arguments." },
  { args: ["prune", "-g"], message: "Unknown option `-g`\nSee `nik prune --help`." },
  { args: ["--bogus"], message: "Unknown option `--bogus`\nSee `nik --help`." },
  {
    args: ["update", "--chek"],
    message: "Unknown option `--chek`\nDid you mean `--check`? See `nik update --help`.",
  },
])("$args exits 2 with a usage message and no frame", async ({ args, message }) => {
  const lock = await readFile(join(root, "niksi-lock.json"), "utf8");

  const result = await runCli(root, ...args);

  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain(message);
  expect(result.stdout).not.toContain("┌");
  expect(await readFile(join(root, "niksi-lock.json"), "utf8")).toBe(lock);
});

test.each([
  { flags: ["-g", "--agent", "nope"] },
  { flags: ["-g", "--copy", "--path", "../outside"] },
])("add $flags exits 2 before it remembers the scope", async ({ flags }) => {
  const config = join(tmp, "niksi-home", "config.json");
  const before = await readFile(config, "utf8");

  const result = await runCli(root, "add", "./skills/demo", ...flags, "-y");

  expect(result.exitCode).toBe(2);
  expect(await readFile(config, "utf8")).toBe(before);
});

test.each([["install"], ["update"], ["list"], ["audit"], ["enable"], ["disable"], ["remove"]])(
  "%s from the home directory notes global scope on stderr",
  async (command) => {
    const result = await runCli(tmp, command);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("●  Home directory. Using global scope.");
    expect(result.stdout).not.toContain("Home directory");
  },
);

test.each([
  {
    args: ["remove"],
    message: "nik remove needs to know which skills, and there is no terminal to ask.",
  },
  {
    args: ["remove", "demo"],
    message: "nik remove needs confirmation, and there is no terminal to ask.",
  },
])("a prompt without a terminal or a flag exits 2: $args", async ({ args, message }) => {
  const result = await runCli(root, ...args);

  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain(message);
  expectFrameClosed(result.stdout);
  expect(existsSync(join(root, ".claude", "skills", "demo"))).toBe(true);
});

test("add without --yes and without a terminal writes nothing and exits 2", async () => {
  const fresh = join(tmp, "unconfirmed");
  await mkdir(join(fresh, ".git"), { recursive: true });
  await makeSkill(join(fresh, "skills"), "demo");

  const result = await runCli(fresh, "add", "./skills/demo", "-p", "--agent", "claude");

  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain("nik add needs confirmation");
  expect(existsSync(join(fresh, "niksi-lock.json"))).toBe(false);
  expect(existsSync(join(fresh, ".claude", "skills", "demo"))).toBe(false);
});

test("skill names after -- reach the command, so a name that starts with a dash is not an option", async () => {
  const result = await runCli(root, "remove", "-p", "-y", "--", "--sample");

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Not installed (project): --sample");
});

test("an error after the frame opens closes the frame", async () => {
  const result = await runCli(root, "remove", "nope", "-y");

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Not installed (project): nope");
  expectFrameClosed(result.stdout);
});

test("install --frozen-lockfile without a lockfile prints one plain error and no frame", async () => {
  const fresh = await freshProject("frozen");

  const result = await runCli(fresh, "install", "--frozen-lockfile");

  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toStartWith(
    "No lockfile at ~/frozen/niksi-lock.json. Nothing installed.\n",
  );
  expect(result.stderr).not.toContain("■");
});

test("a lockfile entry with an unknown track names the file, entry, value, choices, and a remedy", async () => {
  const fresh = await freshProject("bad-track");
  await writeFile(
    join(fresh, "niksi-lock.json"),
    JSON.stringify({ lockfileVersion: 2, skills: { demo: { track: "nope" } } }),
  );

  const result = await runCli(fresh, "list");

  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe(
    [
      '~/bad-track/niksi-lock.json: demo: unknown track "nope", expected auto or pin',
      "Fix the entry by hand, or delete it and add the skill again.",
      "",
    ].join("\n"),
  );
});

test("add --yes with no scope flag checks niksi.json before it opens the frame", async () => {
  const fresh = await freshProject("bad-config-add");
  await makeSkill(join(fresh, "skills"), "demo");
  await writeFile(join(fresh, "niksi.json"), '{"policy":{"source":{}}}\n');

  const result = await runCli(fresh, "add", "./skills/demo", "--agent", "claude", "-y");

  expect(result.exitCode).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("niksi.json: unknown key policy.source\n");
});

test("an unknown key in niksi.json points at the configuration docs", async () => {
  const fresh = await freshProject("bad-config");
  await writeFile(join(fresh, "niksi.json"), '{"policy":{"source":{}}}\n');

  const result = await runCli(fresh, "install");

  expect(result.exitCode).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("niksi.json: unknown key policy.source\n");
  expect(result.stderr).toContain("docs/configuration.md#project-configuration");
  expect(result.stderr).not.toContain("--help");
});
