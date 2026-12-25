import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { $ } from "bun";
import {
  cli,
  cliEnv,
  cliRunner,
  commitAll,
  initRepo,
  makeSkill,
  tagHead,
  type RunCli,
} from "../test-cli.ts";

interface LockSkill {
  path: string;
  [key: string]: unknown;
}

let tmp: string;
let runCli: RunCli;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-gone-test-")));
  runCli = cliRunner(tmp);
  // Without a terminal, `nik remove` and `nik add` need -y to confirm.
  const nik = join(tmp, "bin", "nik");
  await mkdir(dirname(nik));
  await writeFile(nik, `#!/bin/sh\nexec '${process.execPath}' '${cli}' "$@" -y\n`);
  await chmod(nik, 0o755);
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const paste = (cwd: string, command: string): Promise<number> => {
  const env = { ...cliEnv(tmp), PATH: `${join(tmp, "bin")}:${process.env.PATH}` };
  const child = Bun.spawn(["sh", "-c", command], { cwd, env, stdout: "ignore", stderr: "ignore" });
  return child.exited;
};

const readSkills = async (project: string): Promise<Record<string, LockSkill>> =>
  JSON.parse(await readFile(join(project, "niksi-lock.json"), "utf8")).skills;

const makeProject = async (name: string): Promise<string> => {
  const project = join(tmp, name);
  await mkdir(join(project, ".git"), { recursive: true });
  return project;
};

const makeSource = async (name: string, skills: string[]): Promise<string> => {
  const repo = join(tmp, name);
  for (const skill of skills) await makeSkill(join(repo, "skills"), skill, "version one\n");
  await initRepo(repo);
  await release(repo, "v1.0.0");
  return repo;
};

const writeSkill = async (repo: string, path: string, name: string): Promise<void> => {
  await mkdir(join(repo, path), { recursive: true });
  await writeFile(
    join(repo, path, "SKILL.md"),
    `---\nname: ${name}\ndescription: test\n---\nversion two\n`,
  );
};

const release = async (repo: string, tag: string): Promise<void> => {
  await commitAll(repo, tag);
  await tagHead(repo, tag);
};

// The report is the one place where the commands of a run are on disk.
const reportOf = async (project: string, ...args: string[]): Promise<string> => {
  const result = await runCli(project, "update", ...args, "-y", "--report", "update.md");
  expect(result.exitCode).toBe(1);
  return readFile(join(project, "update.md"), "utf8");
};

const commandsIn = (report: string): string[] =>
  [...report.matchAll(/`(nik [^`]+)`/gu)].map(([, command]) => command!);

test.each([
  { placement: "link", flags: ["--agent", "claude"], ref: "", dir: ".claude/skills" },
  {
    placement: "agent-copy",
    flags: ["--copy", "--agent", "claude,universal"],
    ref: "",
    dir: ".agents/skills",
  },
  { placement: "path-copy", flags: ["--copy", "--path", "my skills"], ref: "", dir: "my skills" },
  { placement: "pinned", flags: ["--agent", "claude"], ref: "@v1.0.0", dir: ".claude/skills" },
])(
  "the commands for a skill at a new path replace it in place ($placement)",
  async ({ placement, flags, ref, dir }) => {
    const repo = await makeSource(`moved-${placement}`, ["deploy", "kept"]);
    const project = await makeProject(`moved-${placement}-project`);
    const url = pathToFileURL(repo).href;
    const added = await runCli(project, "add", `${url}${ref}`, "deploy", ...flags, "-p", "-y");
    expect(added.exitCode).toBe(0);
    const before = (await readSkills(project)).deploy!;
    await rm(join(repo, "skills", "deploy"), { recursive: true });
    await writeSkill(repo, "skills/ops deploy", "deploy");
    await release(repo, "v2.0.0");

    const report = await reportOf(project, "deploy");

    expect((await readSkills(project)).deploy).toEqual(before);
    const commands = commandsIn(report);
    expect(commands).toHaveLength(2);
    for (const command of commands) expect(await paste(project, command)).toBe(0);
    const { path, source, track, copy, copyPath, agents, ...rest } = (await readSkills(project))
      .deploy!;
    expect({ path, source, track, copy, copyPath, agents }).toEqual({
      path: "skills/ops deploy",
      source: before.source,
      track: before.track,
      copy: before.copy,
      copyPath: before.copyPath,
      agents: before.agents,
    });
    expect(rest).toMatchObject(ref ? { pinnedAs: "v2.0.0" } : { tag: "v2.0.0" });
    expect(await readFile(join(project, dir, "deploy", "SKILL.md"), "utf8")).toContain(
      "version two",
    );
  },
);

test("a skill that its Git source deleted is removed by the command in the report", async () => {
  const repo = await makeSource("deleted", ["deploy", "kept"]);
  const project = await makeProject("deleted-project");
  const url = pathToFileURL(repo).href;
  await runCli(project, "add", url, "--all", "--agent", "claude", "-p", "-y");
  await rm(join(repo, "skills", "deploy"), { recursive: true });
  await release(repo, "v2.0.0");

  const commands = commandsIn(await reportOf(project, "--all"));

  expect(commands).toEqual(["nik remove deploy -p"]);
  expect(await paste(project, commands[0]!)).toBe(0);
  expect(Object.keys(await readSkills(project))).toEqual(["kept"]);
  expect(existsSync(join(project, ".claude", "skills", "deploy"))).toBe(false);
});

test("each skill that shares the name of a gone one gets a command that adds that one", async () => {
  const repo = await makeSource("shared", ["deploy"]);
  const project = await makeProject("shared-project");
  await runCli(project, "add", pathToFileURL(repo).href, "deploy", "--agent", "claude", "-p", "-y");
  await rm(join(repo, "skills", "deploy"), { recursive: true });
  await writeSkill(repo, "skills/ops", "deploy");
  await writeSkill(repo, "skills/web", "deploy");
  await writeSkill(repo, "plugins/x/skills/deploy", "deploy");
  await release(repo, "v2.0.0");

  const [remove, ...adds] = commandsIn(await reportOf(project, "deploy"));

  const added: string[] = [];
  for (const add of adds) {
    expect(await paste(project, remove!)).toBe(0);
    expect(await paste(project, add)).toBe(0);
    added.push((await readSkills(project)).deploy!.path);
  }
  expect(added).toEqual(["plugins/x/skills/deploy", "skills/ops", "skills/web"]);
});

test("a skill that moved inside a local source keeps its files and gets no command to switch", async () => {
  const project = await makeProject("local-project");
  await makeSkill(join(project, "team"), "deploy");
  await makeSkill(join(project, "team"), "kept");
  await runCli(project, "add", "./team", "--all", "--agent", "claude", "-p", "-y");
  await rm(join(project, "team", "deploy"), { recursive: true });
  await writeSkill(project, "team/ops/deploy", "deploy");
  // Outside the directory that was added, so not a candidate.
  await writeSkill(project, "elsewhere/deploy", "deploy");

  const report = await reportOf(project, "deploy");

  expect(report).toContain("It has a skill with the same name at `team/ops/deploy`.");
  expect(report).toContain("Any installed files stay until you delete them.");
  expect(commandsIn(report)).toEqual(["nik remove deploy -p"]);
  expect(await paste(project, "nik remove deploy -p")).toBe(0);
  expect(Object.keys(await readSkills(project))).toEqual(["kept"]);
  expect(existsSync(join(project, ".niksi", "skills", "deploy", "SKILL.md"))).toBe(true);
});

test("a skill that its local source deleted keeps its files, as the report says", async () => {
  const project = await makeProject("local-deleted-project");
  await makeSkill(join(project, "team"), "deploy");
  await runCli(project, "add", "./team", "--all", "--agent", "claude", "-p", "-y");
  await rm(join(project, "team", "deploy"), { recursive: true });
  await makeSkill(join(project, "team"), "other");

  const report = await reportOf(project, "deploy");

  expect(report).toContain(
    "Run `nik remove deploy -p` to stop tracking it. Any installed files stay until you delete them.",
  );
  expect(await paste(project, "nik remove deploy -p")).toBe(0);
  expect(await readSkills(project)).toEqual({});
  expect(existsSync(join(project, ".niksi", "skills", "deploy", "SKILL.md"))).toBe(true);
});

test("a skill whose folder another skill needs gets no command to switch", async () => {
  const repo = await makeSource("needed", ["deploy"]);
  await makeSkill(join(repo, "skills", "deploy"), "inner");
  await release(repo, "v1.1.0");
  const project = await makeProject("needed-project");
  const flags = ["--copy", "--agent", "claude", "-p", "-y"];
  await runCli(project, "add", pathToFileURL(repo).href, "deploy", ...flags);
  const inner = "./.claude/skills/deploy/inner";
  expect((await runCli(project, "add", inner, "--agent", "claude", "-p", "-y")).exitCode).toBe(0);
  await rm(join(repo, "skills", "deploy"), { recursive: true });
  await writeSkill(repo, "skills/ops", "deploy");
  await release(repo, "v2.0.0");

  const report = await reportOf(project, "deploy");

  expect(report).toContain("same name at `skills/ops`");
  expect(commandsIn(report)).toEqual(["nik remove deploy -p"]);
  expect(await paste(project, "nik remove deploy -p")).toBe(0);
  expect(existsSync(join(project, ".claude", "skills", "deploy", "SKILL.md"))).toBe(true);
});

test("a check reports a skill at a new path as gone, exits 1, and changes nothing", async () => {
  const repo = await makeSource("checked", ["deploy"]);
  const project = await makeProject("checked-project");
  await runCli(project, "add", pathToFileURL(repo).href, "deploy", "--agent", "claude", "-p", "-y");
  const before = await readSkills(project);
  await rm(join(repo, "skills", "deploy"), { recursive: true });
  await writeSkill(repo, "skills/ops", "deploy");
  await release(repo, "v2.0.0");

  const text = await runCli(project, "update", "--check");
  const json = await runCli(project, "update", "--check", "--json");

  expect([text.exitCode, json.exitCode]).toEqual([1, 1]);
  const [skill] = JSON.parse(json.stdout).skills;
  expect(skill.verdict).toBe("gone");
  expect(Object.keys(skill).toSorted()).toEqual([
    "name",
    "path",
    "recorded",
    "source",
    "track",
    "upstream",
    "verdict",
  ]);
  expect(await readSkills(project)).toEqual(before);
});

interface TraceEvent {
  event: string;
  argv?: string[];
}

// Every Git process writes its own trace file. A fetch of blobs names them on stdin.
const blobFetches = async (trace: string): Promise<number> => {
  const files = await readdir(trace);
  const starts = await Promise.all(
    files.map(async (file) =>
      (await readFile(join(trace, file), "utf8"))
        .trim()
        .split("\n")
        .map((line): TraceEvent => JSON.parse(line))
        .find(({ event }) => event === "start"),
    ),
  );
  return starts.filter((start) => start?.argv?.includes("--stdin") && start.argv.includes("fetch"))
    .length;
};

test("the search for the gone skills of one source takes one fetch, however many are gone", async () => {
  const names = ["alpha", "bravo", "charlie", "delta"];
  const repo = await makeSource("fetched", names);
  // Without these settings, a local clone is complete and nothing is left to fetch.
  await $`git -C ${repo} config uploadpack.allowFilter true`.quiet();
  await $`git -C ${repo} config uploadpack.allowAnySHA1InWant true`.quiet();
  const project = await makeProject("fetched-project");
  await runCli(project, "add", pathToFileURL(repo).href, "--all", "--agent", "claude", "-p", "-y");
  await rm(join(repo, "skills"), { recursive: true });
  for (const name of names) await writeSkill(repo, `ops/${name}`, name);
  await release(repo, "v2.0.0");
  const trace = await mkdtemp(join(tmp, "trace-"));

  const result = await cliRunner(tmp, { GIT_TRACE2_EVENT: trace })(project, "update", "--check");

  expect(result.exitCode).toBe(1);
  expect(await blobFetches(trace)).toBe(1);
});
