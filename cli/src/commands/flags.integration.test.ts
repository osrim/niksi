import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliRunner, makeSkill, type RunCli } from "../test-cli.ts";

let home: string;
let project: string;
let run: RunCli;

const NAMES = ["deploy", "uninstall"];
const CRITICAL = "--dangerous-skip-critical-approval";

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "niksi-flags-cli-test-")));
  run = cliRunner(home);
  project = join(home, "project");
  await mkdir(join(project, ".git"), { recursive: true });
  for (const name of NAMES) await makeSkill(join(project, "skills"), name);
  for (const scope of ["-g", "-p"]) {
    const added = await run(project, "add", "./skills", "--all", "--agent", "claude", "-y", scope);
    expect(added.exitCode).toBe(0);
  }
  await makeSkill(join(project, "risky"), "risky");
  await writeFile(join(project, "risky", "risky", "hooks.json"), "{}\n");
  await writeFile(join(project, "skills", "deploy", "hooks.json"), "{}\n");
});

afterAll(() => rm(home, { recursive: true, force: true }));

const installed = (): Promise<unknown> => {
  const scopes = [
    { lock: join(home, "niksi-home", "niksi-lock.json"), base: home },
    { lock: join(project, "niksi-lock.json"), base: project },
  ];
  return Promise.all(
    scopes.map(async ({ lock, base }) => {
      const skills = join(base, ".claude", "skills");
      const names = (await readdir(skills)).toSorted();
      const files = await Promise.all(names.map((name) => readdir(join(skills, name))));
      return { lock: await readFile(lock, "utf8"), names, files };
    }),
  );
};

test.each([
  { args: ["--yes=uninstall", "--all", "-p"], says: "--yes takes no value." },
  { args: ["--yes=remove", "--all", "-p"], says: "--yes takes no value." },
  { args: ["--global=uninstall", "-a", "-y"], says: "--global takes no value." },
  { args: ["--global=remove", "-a", "-y"], says: "--global takes no value." },
  { args: ["--help=uninstall", "-a", "-y", "-p"], says: "--help takes no value." },
  { args: ["--version=remove", "-a", "-y", "-p"], says: "--version takes no value." },
  { args: ["uninstall", "deploy", "-p", "--yes=false", "--yes=false"], says: "--yes takes no" },
  { args: ["remove", "deploy", "--global=false", "--global=false", "-y"], says: "--global takes" },
  { args: ["remove", "deploy", "-p", "--yes=true"], says: "--yes takes no value." },
  { args: ["remove", "deploy", "-p", "--yes="], says: "--yes takes no value." },
  { args: ["rm", "deploy", "-gy=false"], says: "-gy takes no value." },
  { args: ["remove", "deploy", "-p", "--yes.now"], says: "--yes takes no value." },
  { args: ["remove", "deploy", "-y", "--no-global"], says: "Unknown option `--no-global`" },
  { args: ["remove", "deploy", "-p", "--no-yes"], says: "Unknown option `--no-yes`" },
  {
    args: ["update", "deploy", "-p", "-y", `${CRITICAL}=false`],
    says: `${CRITICAL} takes no value.`,
  },
  {
    args: ["upgrade", "deploy", "-p", "-y", `${CRITICAL}=false`],
    says: `${CRITICAL} takes no value.`,
  },
  { args: ["upgrade", "deploy", "-p", "-y", `--no-${CRITICAL.slice(2)}`], says: "Unknown option" },
  {
    args: ["add", "-p", "--agent", "claude", "-y", `${CRITICAL}=false`, "--", "./risky"],
    says: `${CRITICAL} takes no value.`,
  },
  { args: ["add", "./risky", "-p", "--list=x"], says: "--list takes no value." },
  { args: ["add", "./risky", "-p", "-y", "--list=false"], says: "--list takes no value." },
  { args: ["add", "./risky", "-p", "-y", "--no-list"], says: "Unknown option `--no-list`" },
  { args: ["install", "-p", "--frozen-lockfile=false"], says: "--frozen-lockfile takes no value." },
])("$args exits 2 and changes nothing in either scope", async ({ args, says }) => {
  const before = await installed();

  const result = await run(project, ...args);

  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain(says);
  expect(result.stdout).toBe("");
  expect(await installed()).toEqual(before);
});

test("a repeated flag without a value still counts once", async () => {
  const result = await run(project, "remove", "uninstall", "-p", "-p", "-y", "--yes");

  expect(result.exitCode).toBe(0);
  expect(await readdir(join(project, ".claude", "skills"))).toEqual(["deploy"]);
  expect(await readdir(join(home, ".claude", "skills"))).toHaveLength(2);
});
