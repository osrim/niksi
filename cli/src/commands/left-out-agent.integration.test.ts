import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { $ } from "bun";
import {
  cli,
  cliEnv,
  cliRunner,
  commitAll,
  initRepo,
  makeSkill,
  type RunResult,
} from "../test-cli.ts";

let tmp: string;
let bin: string;
let repo: string;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-left-out-test-")));
  // Only git, so an agent installed on this machine is never detected.
  bin = join(tmp, "bin");
  await mkdir(bin);
  await symlink(Bun.which("git")!, join(bin, "git"));
  repo = join(tmp, "source");
  await makeSkill(join(repo, "skills"), "alpha");
  await makeSkill(join(repo, "skills"), "bravo");
  await makeSkill(join(repo, "a", "b", "c", "deep"), "charlie");
  await initRepo(repo);
  await commitAll(repo, "first");
});

afterAll(() => rm(tmp, { recursive: true, force: true }));

// Git reads the fixture repository for this GitHub URL, so no test needs the network.
const GITHUB = "https://github.com/acme/skills";
const gitConfig = (): string =>
  `[url "${pathToFileURL(repo).href}"]\n\tinsteadOf = ${GITHUB}\n[protocol "file"]\n\tallow = always\n`;

interface Person {
  root: string;
  home: string;
  run: (...args: string[]) => Promise<RunResult>;
  paste: (command: string) => Promise<number>;
}

// A person with these files in their home, in a checkout of a project whose lockfile `add` wrote.
const person = async (
  name: string,
  homeFiles: string[],
  adds: string[][] = [[pathToFileURL(repo).href, "--all", "--agent", "claude"]],
): Promise<Person> => {
  const origin = join(tmp, `${name}-origin`);
  const root = join(tmp, name);
  const home = join(tmp, `${name}-home`);
  for (const dir of [origin, root]) {
    await mkdir(join(dir, ".git"), { recursive: true });
    await makeSkill(join(dir, "my skills"), "local");
  }
  const authorHome = join(tmp, "author-home");
  await mkdir(authorHome, { recursive: true });
  await writeFile(join(authorHome, ".gitconfig"), gitConfig());
  for (const args of adds) {
    const added = await cliRunner(authorHome)(origin, "add", ...args, "-p", "-y");
    expect(added.exitCode).toBe(0);
  }
  await cp(join(origin, "niksi-lock.json"), join(root, "niksi-lock.json"));
  await mkdir(home, { recursive: true });
  for (const file of homeFiles) {
    await mkdir(join(home, file, ".."), { recursive: true });
    await writeFile(join(home, file), "");
  }
  const env = { CI: undefined, PATH: bin };
  await writeFile(join(home, ".gitconfig"), gitConfig());
  const run = cliRunner(home, env);
  return {
    root,
    home,
    run: (...args) => run(root, ...args),
    paste: async (command) => {
      const nik = `nik() { ${$.escape(process.execPath)} ${$.escape(cli)} "$@"; }`;
      const child = Bun.spawn(["/bin/sh", "-c", `${nik}; ${command} -y`], {
        cwd: root,
        env: { ...cliEnv(home), ...env },
        stdout: "ignore",
        stderr: "ignore",
      });
      return await child.exited;
    },
  };
};

const commandsIn = ({ stdout }: RunResult): string[] => stdout.match(/nik add .+$/gmu) ?? [];

const lockOf = async (root: string): Promise<Record<string, Record<string, unknown>>> =>
  JSON.parse(await readFile(join(root, "niksi-lock.json"), "utf8")).skills;

test("a left-out agent is named with a command that adds it at the recorded content", async () => {
  const kiro = await person("kiro", [".kiro/settings.json"]);
  const before = await lockOf(kiro.root);
  await makeSkill(join(repo, "skills"), "alpha", "changed upstream\n");
  await commitAll(repo, "second");

  const result = await kiro.run("install");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("Kiro can't use 2 skills: alpha, bravo");
  expect(result.stdout.trimEnd().split("\n").at(-1)).toContain("Installed 2 skills (project).");
  const commands = commandsIn(result);
  expect(commands).toHaveLength(1);

  expect(await kiro.paste(commands[0]!)).toBe(0);

  const agents = ["claude", "kiro"];
  expect(await lockOf(kiro.root)).toEqual({
    alpha: { ...before.alpha, agents },
    bravo: { ...before.bravo, agents },
  });
  expect(existsSync(join(kiro.root, ".kiro", "skills", "alpha", "SKILL.md"))).toBe(true);
  expect(commandsIn(await kiro.run("install"))).toEqual([]);
});

test("the command works for a tree URL, a local path, and a copy", async () => {
  const kiro = await person(
    "kinds",
    [".kiro/settings.json"],
    [
      [`${GITHUB}/tree/main/a/b/c/deep`, "charlie", "--agent", "claude"],
      ["./my skills/local", "--agent", "claude"],
      [GITHUB, "bravo", "--copy", "--agent", "claude"],
      [GITHUB, "alpha", "--copy", "--path", "docs"],
    ],
  );
  const before = await lockOf(kiro.root);

  const result = await kiro.run("install");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("Kiro can't use 3 skills: bravo, charlie, local");
  const commands = commandsIn(result);
  expect(commands).toHaveLength(3);
  for (const command of commands) expect(await kiro.paste(command)).toBe(0);
  const agents = ["claude", "kiro"];
  expect(await lockOf(kiro.root)).toEqual({
    alpha: before.alpha!,
    bravo: { ...before.bravo, agents },
    charlie: { ...before.charlie, agents },
    local: { ...before.local, agents },
  });
  expect(commandsIn(await kiro.run("install"))).toEqual([]);
});

test("global scope names the global lockfile and a command with -g", async () => {
  const kiro = await person("global", [".kiro/settings.json"]);
  const added = await kiro.run("add", GITHUB, "bravo", "-g", "--agent", "claude", "-y");
  expect(added.exitCode).toBe(0);
  await rm(join(kiro.home, "niksi-home", "config.json"));

  const [command] = commandsIn(await kiro.run("install", "-g"));

  expect(await kiro.paste(command!)).toBe(0);
  expect(existsSync(join(kiro.home, ".kiro", "skills", "bravo", "SKILL.md"))).toBe(true);
  expect(commandsIn(await kiro.run("install", "-g"))).toEqual([]);
});

test.each([
  ["no agent", []],
  ["an agent that reads .claude/skills too", [".cursor/settings.json"]],
  ["several agents and no choice", [".kiro/settings.json", ".claude/settings.json"]],
  ["a home folder with only skills in it", [".kiro/skills/other/SKILL.md"]],
])("the note stays silent with %s", async (name, homeFiles) => {
  const { run } = await person(name.replaceAll(/\W/gu, "-"), homeFiles);

  const result = await run("install");

  expect(result.exitCode).toBe(0);
  expect(commandsIn(result)).toEqual([]);
});

test("with several agents installed, the one the person chose is named", async () => {
  const both = await person("chosen", [".kiro/settings.json", ".claude/settings.json"]);

  expect(commandsIn(await both.run("install", "--agent", "kiro"))).toHaveLength(1);
  expect(commandsIn(await both.run("install"))).toEqual([]);

  const config = join(both.home, "niksi-home");
  await mkdir(config, { recursive: true });
  await writeFile(join(config, "config.json"), JSON.stringify({ agents: ["kiro"] }));
  expect(commandsIn(await both.run("install"))).toHaveLength(1);
  await writeFile(join(config, "config.json"), JSON.stringify({ agents: ["claude", "kiro"] }));
  expect(commandsIn(await both.run("install"))).toEqual([]);
});

test("a project folder, a skill the person already has, and CI print no note", async () => {
  const teammate = await person("teammate", []);
  await mkdir(join(teammate.root, ".kiro", "steering"), { recursive: true });
  expect(commandsIn(await teammate.run("install"))).toEqual([]);

  const kiro = await person("own", [
    ".kiro/settings.json",
    ".kiro/skills/alpha/SKILL.md",
    ".kiro/skills/bravo/SKILL.md",
    ".kiro/skills/charlie/SKILL.md",
  ]);
  expect(commandsIn(await kiro.run("install"))).toEqual([]);

  const ci = await person("ci", [".kiro/settings.json"]);
  const inCi = await cliRunner(ci.home, { PATH: bin })(ci.root, "install");
  expect(inCi.exitCode).toBe(0);
  expect(commandsIn(inCi)).toEqual([]);
});

test("a skill whose edits install kept is not in the command", async () => {
  const kiro = await person("edited", [".kiro/settings.json"]);
  expect((await kiro.run("install")).exitCode).toBe(0);
  await writeFile(join(kiro.root, ".niksi", "skills", "alpha", "SKILL.md"), "my edit\n");

  const result = await kiro.run("install");

  expect(result.exitCode).toBe(1);
  const [command] = commandsIn(result);
  expect(command).toContain("skills/bravo");
  expect(command).not.toContain("skills/alpha");
});
