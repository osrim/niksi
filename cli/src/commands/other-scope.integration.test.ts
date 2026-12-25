import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cliRunner, makeSkill, type RunCli } from "../test-cli.ts";
import { captureEnv } from "../test-env.ts";

type Flag = "-g" | "-p";

interface Fixture {
  home: string;
  project: string;
  runCli: RunCli;
}

let tmp: string;
let source: string;
const restoreEnv = captureEnv("HOME", "NIKSI_HOME");

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-other-scope-cli-test-")));
  source = join(tmp, "source");
  for (const name of ["here", "code-review", "tidy"]) await makeSkill(source, name);
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

// `here` is in the scope of `flag`, and the other skills are in the other scope.
const setup = async (name: string, flag: Flag, elsewhere: string[]): Promise<Fixture> => {
  const home = join(tmp, name);
  const project = join(home, "project");
  await mkdir(join(project, ".git"), { recursive: true });
  const runCli = cliRunner(home);
  const add = async (to: Flag, names: string[]): Promise<void> => {
    const added = await runCli(project, "add", source, ...names, to, "--agent", "claude", "-y");
    expect(added.exitCode).toBe(0);
  };
  await add(flag, ["here"]);
  if (elsewhere.length > 0) await add(flag === "-g" ? "-p" : "-g", elsewhere);
  return { home, project, runCli };
};

const lockFile = ({ home, project }: Fixture, flag: Flag): string =>
  join(flag === "-g" ? join(home, "niksi-home") : project, "niksi-lock.json");

const entries = async (
  fixture: Fixture,
  flag: Flag,
): Promise<Record<string, { disabled?: boolean }>> =>
  JSON.parse(await readFile(lockFile(fixture, flag), "utf8")).skills;

const printedCommands = (stderr: string): string[] =>
  [...stderr.matchAll(/`(nik [^`]+)`/gu)].map((match) => match[1]!);

// Runs a printed command as a shell reads it, plus -y in place of the terminal's answer.
const paste = async ({ project, runCli }: Fixture, command: string) => {
  const words = await new Response(
    Bun.spawn(["sh", "-c", `nik() { printf '%s\\n' "$@"; }; ${command}`], { stdout: "pipe" })
      .stdout,
  ).text();
  const [name, ...args] = words.trimEnd().split("\n");
  return runCli(project, name!, "-y", ...args);
};

const DIRECTIONS = [
  ["-p", "-g"],
  ["-g", "-p"],
] as const;

test.each(DIRECTIONS)(
  "remove %s names the other scope, and the printed command removes the skills there",
  async (flag, other) => {
    const fixture = await setup(`remove${flag}`, flag, ["code-review", "tidy"]);

    const refused = await fixture.runCli(
      fixture.project,
      "remove",
      "code-review",
      "here",
      "tidy",
      flag,
      "-y",
    );

    expect(refused.exitCode).toBe(1);
    expect(Object.keys(await entries(fixture, flag))).toEqual(["here"]);
    expect(printedCommands(refused.stderr)).toEqual([`nik remove code-review tidy ${other}`]);

    const pasted = await paste(fixture, printedCommands(refused.stderr)[0]!);
    expect(pasted.exitCode).toBe(0);
    expect(await entries(fixture, other)).toEqual({});
  },
);

test.each(DIRECTIONS)(
  "update %s names the other scope, and the printed command runs there",
  async (flag, other) => {
    const fixture = await setup(`update${flag}`, flag, ["code-review"]);

    const refused = await fixture.runCli(fixture.project, "update", "code-review", flag, "-y");

    expect(refused.exitCode).toBe(1);
    expect(printedCommands(refused.stderr)).toEqual([`nik update code-review ${other}`]);
    expect((await paste(fixture, printedCommands(refused.stderr)[0]!)).exitCode).toBe(0);
  },
);

test.each(DIRECTIONS)(
  "disable and enable %s name the other scope, and the printed commands work there",
  async (flag, other) => {
    const fixture = await setup(`toggle${flag}`, flag, ["code-review"]);
    const { project, runCli } = fixture;

    for (const [command, disabled] of [
      ["disable", true],
      ["enable", undefined],
    ] as const) {
      const refused = await runCli(project, command, "code-review", flag, "-y");
      expect(refused.exitCode).toBe(1);
      expect(printedCommands(refused.stderr)).toEqual([`nik ${command} code-review ${other}`]);

      expect((await paste(fixture, printedCommands(refused.stderr)[0]!)).exitCode).toBe(0);
      expect((await entries(fixture, other))["code-review"]!.disabled).toBe(disabled);
    }
  },
);

test("remove with a source that only the other scope records names that scope", async () => {
  const fixture = await setup("remove-source", "-p", ["code-review", "tidy"]);

  const refused = await fixture.runCli(fixture.project, "remove", join(source, "tidy"), "-p", "-y");

  expect(refused.exitCode).toBe(1);
  expect(printedCommands(refused.stderr)).toEqual([`nik remove ${join(source, "tidy")} -g`]);
  expect((await paste(fixture, printedCommands(refused.stderr)[0]!)).exitCode).toBe(0);
  expect(Object.keys(await entries(fixture, "-g"))).toEqual(["code-review"]);
  expect(Object.keys(await entries(fixture, "-p"))).toEqual(["here"]);
});

test("disable with a source that only the other scope records names that scope", async () => {
  const fixture = await setup("source", "-p", ["code-review"]);
  const path = join(source, "code-review");

  const refused = await fixture.runCli(fixture.project, "disable", path, "-p", "-y");

  expect(refused.exitCode).toBe(1);
  expect(printedCommands(refused.stderr)).toEqual([`nik disable ${path} -g`]);
  expect((await paste(fixture, printedCommands(refused.stderr)[0]!)).exitCode).toBe(0);
  expect((await entries(fixture, "-g"))["code-review"]!.disabled).toBe(true);
});

test("update of an unknown name exits 1 when every skill in the scope is disabled", async () => {
  const fixture = await setup("all-disabled", "-p", ["code-review"]);
  const { project, runCli } = fixture;
  expect((await runCli(project, "disable", "here", "-y")).exitCode).toBe(0);

  const refused = await runCli(project, "update", "code-review", "-y");

  expect(refused.exitCode).toBe(1);
  expect(printedCommands(refused.stderr)).toEqual(["nik update code-review -g"]);
});

test.each(["remove", "update", "disable", "enable"])(
  "%s names a folder that niksi does not track, and the printed command adopts it",
  async (command) => {
    const fixture = await setup(`untracked-${command}`, "-p", []);
    const { project, runCli } = fixture;
    await makeSkill(join(project, ".claude", "skills"), "by-hand");

    const refused = await runCli(project, command, "by-hand", "-p", "-y");

    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain(".claude/skills/by-hand");
    expect(printedCommands(refused.stderr)).toEqual(["nik adopt by-hand -p"]);
    expect(existsSync(join(project, ".claude", "skills", "by-hand", "SKILL.md"))).toBe(true);

    expect((await paste(fixture, printedCommands(refused.stderr)[0]!)).exitCode).toBe(0);
    expect(Object.keys(await entries(fixture, "-p"))).toContain("by-hand");
  },
);

test.each(["remove", "update", "disable", "enable"])(
  "a broken lockfile in the other scope does not hide the first error of %s",
  async (command) => {
    const fixture = await setup(`broken-${command}`, "-p", []);
    await writeFile(lockFile(fixture, "-g"), "{not json");

    const refused = await fixture.runCli(fixture.project, command, "nope", "-p", "-y");

    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("Not installed (project): nope");
    expect(refused.stderr).toContain("Installed: here");
  },
);

test.each(["remove", "update", "disable", "enable"])(
  "%s guesses a misspelled name and does not act on the guess",
  async (command) => {
    const fixture = await setup(`typo-${command}`, "-p", []);
    const { project, runCli } = fixture;
    if (command === "enable") {
      expect((await runCli(project, "disable", "here", "-y")).exitCode).toBe(0);
    }
    const before = await readFile(lockFile(fixture, "-p"), "utf8");

    const refused = await runCli(project, command, "heer", "-p", "-y");

    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("Did you mean here?");
    expect(refused.stderr).not.toContain("Installed:");
    expect(await readFile(lockFile(fixture, "-p"), "utf8")).toBe(before);
    expect(existsSync(join(project, ".claude", "skills", "here"))).toBe(command !== "enable");
  },
);
