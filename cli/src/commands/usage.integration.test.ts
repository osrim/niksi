import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { pathToFileURL } from "node:url";
import { cliRunner, commitAll, initRepo, makeSkill, type RunCli } from "../test-cli.ts";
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
    "help",
  ]) {
    expect(result.stdout).toMatch(new RegExp(`^\\s+${command}\\b`, "mu"));
  }
});

test.each([
  { typed: ["help"], same: ["--help"] },
  { typed: ["help", "add"], same: ["add", "--help"] },
  { typed: ["help", "rm"], same: ["remove", "--help"] },
  { typed: ["help", "--", "add"], same: ["add", "--help"] },
  { typed: ["-p", "remove", "help", "--help"], same: ["remove", "--help"] },
  { typed: ["help", "help"], same: ["help", "--help"] },
  { typed: ["uninstall", "--help"], same: ["remove", "--help"] },
  { typed: ["upgrade", "--help"], same: ["update", "--help"] },
])("$typed prints what $same prints and exits 0", async ({ typed, same }) => {
  const [result, expected] = [await runCli(root, ...typed), await runCli(root, ...same)];

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toStartWith(`nik/${pkg.version}\n\nUsage:\n`);
  expect(result.stdout).toBe(expected.stdout);
  expect(result.stderr).toBe("");
});

test("nik help --help describes help, not the whole CLI", async () => {
  const result = await runCli(root, "help", "--help");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("$ nik help [command]");
  expect(result.stdout).toContain("Examples:");
  expect(result.stdout).not.toContain("Exit codes:");
});

test("a skill named like a command does not replace the command typed after a flag", async () => {
  const project = await freshProject("command-names");
  for (const name of ["help", "uninstall", "list"]) {
    await makeSkill(join(project, "skills"), name);
    const added = await runCli(project, "add", `./skills/${name}`, "--agent", "claude", "-p", "-y");
    expect(added.exitCode).toBe(0);
  }
  const recorded = async (): Promise<string[]> =>
    Object.keys(JSON.parse(await readFile(join(project, "niksi-lock.json"), "utf8")).skills);

  for (const args of [
    ["-p", "update", "help", "-y"],
    ["--verbose", "update", "uninstall", "-p", "-y"],
  ]) {
    expect((await runCli(project, ...args)).exitCode).toBe(0);
    expect(await recorded()).toEqual(["help", "list", "uninstall"]);
  }

  expect((await runCli(project, "-p", "remove", "help", "-y")).exitCode).toBe(0);
  expect(await recorded()).toEqual(["list", "uninstall"]);
  expect((await runCli(project, "-y", "uninstall", "list", "-p")).exitCode).toBe(0);
  expect(await recorded()).toEqual(["uninstall"]);
});

test.each([
  { args: ["-g", "remove", "false", "deploy", "-y"], left: "project" },
  { args: ["remove", "-g", "false", "deploy", "-y"], left: "project" },
  { args: ["remove", "false", "deploy", "-y", "-g"], left: "project" },
  { args: ["-y", "-p", "uninstall", "false", "deploy"], left: "global" },
  { args: ["rm", "-y", "-p", "false", "deploy"], left: "global" },
])("$args removes only what it names, only in its scope", async ({ args, left }) => {
  const home = await realpath(await mkdtemp(join(tmp, "scopes-")));
  const run = cliRunner(home);
  const project = join(home, "project");
  await mkdir(join(project, ".git"), { recursive: true });
  const names = ["123", "deploy", "false"];
  for (const name of names) await makeSkill(join(project, "skills"), name);
  for (const scope of ["-g", "-p"]) {
    const added = await run(project, "add", "./skills", "--all", "--agent", "claude", "-y", scope);
    expect(added.exitCode).toBe(0);
  }

  expect((await run(project, ...args)).exitCode).toBe(0);

  for (const [scope, lock, base] of [
    ["global", join(home, "niksi-home", "niksi-lock.json"), home],
    ["project", join(project, "niksi-lock.json"), project],
  ] as const) {
    const kept = scope === left ? names : ["123"];
    expect(Object.keys(JSON.parse(await readFile(lock, "utf8")).skills).toSorted()).toEqual(kept);
    const onDisk = names.filter((name) => existsSync(join(base, ".claude", "skills", name)));
    expect(onDisk).toEqual(kept);
  }
});

test("a numeric skill name after a flag stays a name", async () => {
  const project = await freshProject("numeric");
  await makeSkill(join(project, "skills"), "007");
  const added = await runCli(project, "add", "./skills/007", "-p", "--agent", "claude", "-y");
  expect(added.exitCode).toBe(0);

  expect((await runCli(project, "remove", "-p", "007", "-y")).exitCode).toBe(0);
  expect(existsSync(join(project, ".claude", "skills", "007"))).toBe(false);
});

test.each([["rm"], ["uninstall"]])("%s removes the skill as remove does", async (alias) => {
  const project = await freshProject(`alias-${alias}`);
  await makeSkill(join(project, "skills"), "demo");
  const added = await runCli(project, "add", "./skills/demo", "-p", "--agent", "claude", "-y");
  expect(added.exitCode).toBe(0);

  const unconfirmed = await runCli(project, alias, "demo", "-p");
  expect(unconfirmed.exitCode).toBe(2);
  expect(unconfirmed.stderr).toContain("nik remove needs confirmation");

  const unknown = await runCli(project, alias, "nope", "-p", "-y");
  expect(unknown.exitCode).toBe(1);

  const removed = await runCli(project, alias, "demo", "-p", "-y");
  expect(removed.exitCode).toBe(0);
  expect(existsSync(join(project, ".claude", "skills", "demo"))).toBe(false);
  expect(JSON.parse(await readFile(join(project, "niksi-lock.json"), "utf8")).skills).toEqual({});
});

test.each([["up"], ["upgrade"]])("%s finds the updates that update finds", async (alias) => {
  const project = await freshProject(`alias-${alias}`);
  await makeSkill(join(project, "skills"), "demo");
  const added = await runCli(project, "add", "./skills/demo", "-p", "--agent", "claude", "-y");
  expect(added.exitCode).toBe(0);
  const current = await runCli(project, alias, "--check", "-p");
  expect(current.exitCode).toBe(0);
  await writeFile(join(project, "skills", "demo", "extra.md"), "More.\n");

  const outdated = await runCli(project, alias, "--check", "-p");
  expect(outdated.exitCode).toBe(1);

  const updated = await runCli(project, alias, "demo", "-p", "-y");
  expect(updated.exitCode).toBe(0);
  expect(existsSync(join(project, ".claude", "skills", "demo", "extra.md"))).toBe(true);
});

test.each([
  ["i", "install"],
  ["ls", "list"],
])("%s runs %s", async (alias, command) => {
  const [short, full] = [await runCli(root, alias, "-p"), await runCli(root, command, "-p")];

  expect(short.exitCode).toBe(0);
  expect(short.stdout).toBe(full.stdout);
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
    args: ["uninstal", "demo"],
    message: "Unknown command: uninstal\nDid you mean `nik uninstall`?",
  },
  { args: ["uinstall", "demo"], message: "Did you mean `nik uninstall`?" },
  { args: ["nuinstall", "demo"], message: "Did you mean `nik uninstall`?" },
  { args: ["ninstall", "demo"], message: "Did you mean `nik uninstall`?" },
  { args: ["unstall", "demo"], message: "Did you mean `nik install` or `nik uninstall`?" },
  { args: ["-p", "uninstal", "demo"], message: "Did you mean `nik uninstall`?" },
  { args: ["help", "--", "nope"], message: "Unknown command: nope" },
  { args: ["help", "add", "--", "list"], message: "Unused args: `list`\nSee `nik help --help`." },
  { args: ["help", "--", "add", "list"], message: "Unused args: `list`" },
  { args: ["upgrad"], message: "Did you mean `nik upgrade`?" },
  {
    args: ["search", "foo"],
    message:
      "niksi has no search.\nIf you know the repository, run `nik add owner/repo` to pick from its skills.",
  },
  { args: ["help", "search"], message: "niksi has no search." },
  {
    args: ["help", "nope"],
    message: "Unknown command: nope\nRun `nik --help` for the command list.",
  },
  {
    args: ["help", "isntall"],
    message: "Unknown command: isntall\nDid you mean `nik help install`?",
  },
  {
    args: ["help", "add", "list"],
    message: "Unused args: `list`\nSee `nik help --help`.",
  },
  { args: ["help", "--bogus"], message: "Unknown option `--bogus`\nSee `nik help --help`." },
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
  { args: ["install", "--", "demo"], message: "nik install takes no arguments." },
  { args: ["install", "--bogus", "demo"], message: "Unknown option `--bogus`" },
  { args: ["list", "--json", "true"], message: "Unused args: `true`\nSee `nik list --help`." },
  {
    args: ["--json", "true", "list"],
    message: "Unknown command: true\nFlags such as `--json` take no value.",
  },
  {
    args: ["-g", "false", "remove", "demo", "-y"],
    message: "Unknown command: false\nFlags such as `--json` take no value.",
  },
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
  expect(result.stderr).toContain("Not installed: --sample");
});

test("an error after the frame opens closes the frame", async () => {
  const result = await runCli(root, "remove", "nope", "-y");

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Not installed: nope");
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

test.each([
  {
    args: ["mattpocock/skills", "--skill", "tdd"],
    stderr:
      "nik has no `--skill`. Name the skill after the repository:\n  nik add mattpocock/skills tdd\n",
    exitCode: 2,
  },
  {
    args: ["https://github.com/mattpocock/skills", "--skill", "tdd"],
    stderr:
      "nik has no `--skill`. Name the skill after the repository:\n  nik add mattpocock/skills tdd\n",
    exitCode: 2,
  },
  {
    args: ["-y", "--skill=001", "o/r", "-s", "tdd", "-g"],
    stderr:
      "nik has no `--skill`. Name the skills after the repository:\n  nik add o/r 001 tdd -y -g\n",
    exitCode: 2,
  },
  {
    args: ["o/r", "--skill", "tdd", "-a", "claude-code"],
    stderr:
      "nik has no `--skill`. Name the skill after the repository:\n  nik add owner/repo <skill>\nFor one agent, use --agent, such as --agent claude.\n",
    exitCode: 2,
  },
  {
    args: ["o/r", "--skill", "*", "-g"],
    stderr: "nik has no `--skill`. Use `--all` for every skill:\n  nik add o/r --all -g\n",
    exitCode: 2,
  },
  {
    args: ["tdd"],
    stderr: "tdd looks like a skill name. Name its repository too:\n  nik add owner/repo tdd\n",
    exitCode: 1,
  },
  {
    args: ["https://skills.sh/mattpocock/skills/tdd", "-g"],
    stderr:
      "That is a skills.sh page. Name the repository and the skill:\n  nik add mattpocock/skills tdd -g\n",
    exitCode: 1,
  },
])("add $args names the command to type, before it opens the frame", async (typed) => {
  const fresh = await freshProject("other-form");

  const result = await runCli(fresh, "add", ...typed.args);

  expect(result).toEqual({ exitCode: typed.exitCode, stdout: "", stderr: typed.stderr });
});

// Git reads https://github.com/o/r from `repo` instead of the network.
const githubAs = async (repo: string): Promise<RunCli> => {
  const config = `${repo}-gitconfig`;
  await writeFile(
    config,
    `[url "${pathToFileURL(repo).href}"]\n\tinsteadOf = https://github.com/o/r\n`,
  );
  return cliRunner(tmp, { GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" });
};

const makeRepo = async (name: string, ...skills: string[]): Promise<string> => {
  const repo = join(tmp, name);
  await mkdir(repo);
  await initRepo(repo);
  for (const skill of skills) await makeSkill(join(repo, "skills"), skill);
  await commitAll(repo, "init");
  return repo;
};

const commandIn = (stderr: string): string[] =>
  / {2}nik (add .*)$/mu.exec(stderr)?.[1]?.split(" ") ?? [];

test("add with a skill name after @ names the skill's command only when the source has that skill", async () => {
  const repo = await makeRepo("ref-form-source", "tdd", "pdf");
  const fresh = await freshProject("ref-form");
  const nik = await githubAs(repo);

  const skill = await nik(fresh, "add", "o/r@tdd", "-p", "-y");
  expect(skill.exitCode).toBe(1);
  expect(skill.stderr).toContain(
    "o/r has no tag, branch, or commit called tdd. It has a skill called tdd:",
  );
  expect(commandIn(skill.stderr)).toEqual(["add", "o/r", "tdd", "-p", "-y"]);
  expect(skill.stdout).not.toContain("Fetch failed");
  expectFrameClosed(skill.stdout);
  expect(existsSync(join(fresh, "niksi-lock.json"))).toBe(false);

  expect((await nik(fresh, ...commandIn(skill.stderr))).exitCode).toBe(0);
  const lock = JSON.parse(await readFile(join(fresh, "niksi-lock.json"), "utf8"));
  expect(Object.keys(lock.skills)).toEqual(["tdd"]);
  expect(lock.skills.tdd.pinnedAs).toBeUndefined();

  const neither = await nik(fresh, "add", "o/r@tddd", "-p", "-y");
  expect(neither.exitCode).toBe(1);
  expect(neither.stderr).toContain("o/r has no tag, branch, or commit called tddd.\n");
  expect(neither.stderr).not.toContain("nik add");
  expect(neither.stderr).not.toContain("skill called");

  const url = await nik(fresh, "add", `${pathToFileURL(repo).href}@tdd`, "-p", "-y");
  expect(url.stderr).toContain("The source has no tag, branch, or commit called tdd.");
  expect(url.stderr).toContain("  nik add owner/repo <skill>\n");
});

test("the command that add prints for --skill installs what was asked", async () => {
  const repo = await makeRepo("skill-form-source", "tdd", "codex", "001", "1");
  const nik = await githubAs(repo);
  for (const [typed, installed] of [
    [["--skill=001", "o/r", "-p", "-y"], ["001"]],
    [
      ["o/r", "-s", "tdd", "--skill", "1", "-p", "--yes"],
      ["1", "tdd"],
    ],
    [
      ["o/r", "--skill", "*", "-p", "-y"],
      ["001", "1", "codex", "tdd"],
    ],
  ] as const) {
    const fresh = await freshProject(`skill-form-${installed.join("-")}`);
    const { stderr } = await nik(fresh, "add", ...typed);
    expect((await nik(fresh, ...commandIn(stderr))).exitCode).toBe(0);
    const lock = JSON.parse(await readFile(join(fresh, "niksi-lock.json"), "utf8"));
    expect(Object.keys(lock.skills).toSorted()).toEqual([...installed].toSorted());
  }
});

test("add never repeats a secret from the address of the source", async () => {
  const fresh = await freshProject("secret-url");
  for (const address of [
    "https://user:FAKE@github.com/o/r",
    "ssh://git:FAKE@host/org/repo",
    "ssh://git:FAKE@host:org/repo",
    "ssh://git:FA/FAKE@host:org/repo",
    "user:FAKE@host/o/r",
  ]) {
    for (const option of [[], ["--skill", "tdd"], ["-s", "*"]]) {
      const { exitCode, stdout, stderr } = await runCli(fresh, "add", address, ...option);
      expect(exitCode).toBe(option.length === 0 ? 1 : 2);
      expect(stdout + stderr).not.toContain("FAKE");
    }
  }
});
