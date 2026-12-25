import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { $ } from "bun";
import {
  cliRunner,
  commitAll,
  initRepo,
  makeSkill,
  type RunCli,
  type RunResult,
} from "../test-cli.ts";

const SKILLS = ["alpha", "beta", "gamma"];
const ADD = ["--all", "-p", "--agent", "claude", "-y"];
const INSTALL = ["install", "--agent", "claude", "-y"];

let tmp: string;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-one-fetch-test-")));
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const writeSkills = async (repo: string, skills: string[], version: string): Promise<void> => {
  for (const skill of skills) {
    await makeSkill(join(repo, "skills"), skill, `${skill} ${version}\n`);
    await writeFile(join(repo, "skills", skill, "notes.md"), `${skill} notes ${version}\n`);
  }
};

// Without the filter setting, a local clone is complete and nothing is left to fetch.
const makeSource = async (name: string, skills = SKILLS): Promise<string> => {
  const repo = join(tmp, name);
  await writeSkills(repo, skills, "one");
  await initRepo(repo);
  await $`git -C ${repo} config uploadpack.allowFilter true`.quiet();
  await $`git -C ${repo} config uploadpack.allowAnySHA1InWant true`.quiet();
  await commitAll(repo, "one");
  return repo;
};

const makeProject = async (name: string, lockFrom?: string): Promise<string> => {
  const root = join(tmp, name);
  await mkdir(join(root, ".git"), { recursive: true });
  if (lockFrom) await cp(join(lockFrom, "niksi-lock.json"), join(root, "niksi-lock.json"));
  return root;
};

interface TraceEvent {
  event: string;
  argv?: string[];
}

// Every Git process writes its own trace file, also the ones that Git starts on its own. A fetch
// of blobs names them on stdin, and a fetch of refs does not.
const blobFetches = async (trace: string): Promise<number> => {
  let count = 0;
  for (const file of await readdir(trace)) {
    const events = (await readFile(join(trace, file), "utf8")).trim().split("\n");
    const start = events
      .map((line): TraceEvent => JSON.parse(line))
      .find(({ event }) => event === "start");
    if (start?.argv?.includes("fetch") && start.argv.includes("--stdin")) count++;
  }
  return count;
};

const counting = async (
  home: string,
  run: (cli: RunCli) => Promise<RunResult>,
): Promise<RunResult & { fetches: number }> => {
  const trace = await mkdtemp(join(tmp, "trace-"));
  const result = await run(cliRunner(join(tmp, home), { GIT_TRACE2_EVENT: trace }));
  return { ...result, fetches: await blobFetches(trace) };
};

const installed = (project: string, skill: string): Promise<string> =>
  readFile(join(project, ".claude", "skills", skill, "notes.md"), "utf8");

const addAll = async (project: string, home: string, ...repos: string[]): Promise<void> => {
  for (const repo of repos) {
    const added = await cliRunner(join(tmp, home))(
      project,
      "add",
      pathToFileURL(repo).href,
      ...ADD,
    );
    expect(added.exitCode).toBe(0);
  }
};

test("add --all fetches the files of every skill at once and prints one line", async () => {
  const repo = await makeSource("add-source");
  const project = await makeProject("add-project");
  const url = pathToFileURL(repo).href;

  const result = await counting("add-home", (cli) => cli(project, "add", url, ...ADD));

  expect(result.exitCode).toBe(0);
  // One for the SKILL.md files that name the skills, one for the rest of their files.
  expect(result.fetches).toBe(2);
  expect(await installed(project, "gamma")).toBe("gamma notes one\n");
  expect(result.stdout.split("\n").filter((line) => line.includes("Fetched"))).toEqual([
    expect.stringContaining(`Fetched 3 skills from ${url}`),
  ]);
  expect(result.stdout).not.toMatch(/\d of \d+ files?\)/u);
});

test("a fresh install fetches once per source, also for entries at different commits", async () => {
  const one = await makeSource("install-one", ["alpha", "beta"]);
  const two = await makeSource("install-two", ["gamma", "delta"]);
  const origin = await makeProject("install-origin");
  await addAll(origin, "install-origin-home", one);
  await writeSkills(one, ["epsilon"], "two");
  await commitAll(one, "two");
  await addAll(origin, "install-origin-home", one, two);
  const project = await makeProject("install-project", origin);

  const result = await counting("install-home", (cli) => cli(project, ...INSTALL));

  expect(result.exitCode).toBe(0);
  expect(result.fetches).toBe(2);
  for (const skill of ["alpha", "beta", "gamma", "delta"]) {
    expect(await installed(project, skill)).toBe(`${skill} notes one\n`);
  }
  expect(await installed(project, "epsilon")).toBe("epsilon notes two\n");
  expect(result.stdout.split("\n").filter((line) => line.includes("Fetched"))).toEqual([
    expect.stringContaining("Fetched 5 skills"),
  ]);
});

test("install lands the skills of one source when the other is gone", async () => {
  const here = await makeSource("gone-here", ["alpha", "beta"]);
  const gone = await makeSource("gone-gone", ["gamma"]);
  const origin = await makeProject("gone-origin");
  await addAll(origin, "gone-origin-home", here, gone);
  const project = await makeProject("gone-project", origin);
  await rm(gone, { recursive: true });

  const result = await counting("gone-home", (cli) => cli(project, ...INSTALL));

  expect(result.exitCode).toBe(1);
  expect(result.fetches).toBe(1);
  expect(result.stdout).toContain("Fetched 2 of 3 skills");
  expect(await installed(project, "alpha")).toBe("alpha notes one\n");
  expect(await installed(project, "beta")).toBe("beta notes one\n");
  expect(existsSync(join(project, ".claude", "skills", "gamma"))).toBeFalse();
  expect(result.stdout + result.stderr).toContain(
    `gamma: cannot reach ${pathToFileURL(gone).href}`,
  );
});

test("install uses the store without the network, and fetches only what the store lacks", async () => {
  const repo = await makeSource("store-source");
  const origin = await makeProject("store-origin");
  await addAll(origin, "store-home", repo);
  await rm(join(tmp, "store-home", ".cache"), { recursive: true });
  await rename(repo, `${repo}-offline`);

  const offline = await makeProject("store-offline", origin);
  const full = await counting("store-home", (cli) => cli(offline, ...INSTALL));

  expect(full.exitCode).toBe(0);
  expect(full.fetches).toBe(0);
  expect(full.stdout).not.toContain("Fetched");
  expect(existsSync(join(tmp, "store-home", ".cache", "niksi", "repos"))).toBeFalse();
  expect(await installed(offline, "beta")).toBe("beta notes one\n");

  await rename(`${repo}-offline`, repo);
  const store = join(tmp, "store-home", "niksi-home", "store");
  const [source] = await readdir(store);
  const beta = (await readdir(join(store, source!))).find((entry) => entry.startsWith("beta@"));
  await rm(join(store, source!, beta!), { recursive: true });
  const partial = await makeProject("store-partial", origin);
  const some = await counting("store-home", (cli) => cli(partial, ...INSTALL));

  expect(some.exitCode).toBe(0);
  expect(some.fetches).toBe(1);
  expect(some.stdout).toContain("Fetched 1 skill\n");
});

test("install needs no network for a path copy in place, also without the store", async () => {
  const repo = await makeSource("copy-source");
  const project = await makeProject("copy-project");
  const added = await cliRunner(join(tmp, "copy-home"))(
    project,
    "add",
    pathToFileURL(repo).href,
    "--all",
    "-y",
    "--copy",
    "--path",
    "published",
  );
  expect(added.exitCode).toBe(0);
  await rm(repo, { recursive: true });

  const result = await counting("copy-other-home", (cli) => cli(project, "install", "-y"));

  expect(result.exitCode).toBe(0);
  expect(result.fetches).toBe(0);
  expect(existsSync(join(tmp, "copy-other-home", ".cache", "niksi", "repos"))).toBeFalse();
});

test("enable fetches the files of every skill at once", async () => {
  const repo = await makeSource("enable-source");
  const project = await makeProject("enable-project");
  await addAll(project, "enable-origin-home", repo);
  const disabled = await cliRunner(join(tmp, "enable-origin-home"))(
    project,
    "disable",
    "--all",
    "-y",
  );
  expect(disabled.exitCode).toBe(0);

  const result = await counting("enable-home", (cli) =>
    cli(project, "enable", "--all", "--agent", "claude", "-y"),
  );

  expect(result.exitCode).toBe(0);
  expect(result.fetches).toBe(1);
  expect(await installed(project, "alpha")).toBe("alpha notes one\n");
});

test("update fetches the old and new files of changed and moved skills at once", async () => {
  const repo = await makeSource("update-source", [...SKILLS, "still"]);
  const project = await makeProject("update-project");
  await addAll(project, "update-origin-home", repo);
  await writeSkills(repo, SKILLS, "two");
  await commitAll(repo, "two");

  const result = await counting("update-home", (cli) => cli(project, "update", "--all", "-y"));

  expect(result.exitCode).toBe(0);
  expect(result.fetches).toBe(1);
  expect(result.stdout).toContain("notes.md | 2 +-");
  for (const skill of SKILLS) expect(await installed(project, skill)).toBe(`${skill} notes two\n`);
  const { skills } = JSON.parse(await readFile(join(project, "niksi-lock.json"), "utf8"));
  expect(skills.still.commit).toBe(skills.alpha.commit);
});

test("add checks every installed skill of a source with one fetch", async () => {
  const repo = await makeSource("again-source");
  const project = await makeProject("again-project");
  await addAll(project, "again-origin-home", repo);

  const result = await counting("again-home", (cli) =>
    cli(project, "add", pathToFileURL(repo).href, ...ADD),
  );

  expect(result.exitCode).toBe(0);
  expect(result.fetches).toBe(2);
  expect(result.stdout).toContain("Checked 3 installed skills");
});

test("a file the source lost fails only its own skill", async () => {
  const repo = await makeSource("lost-source");
  const origin = await makeProject("lost-origin");
  await addAll(origin, "lost-origin-home", repo);
  const oid = (await $`git -C ${repo} rev-parse HEAD:skills/beta/notes.md`.text()).trim();
  await rm(join(repo, ".git", "objects", oid.slice(0, 2), oid.slice(2)), { force: true });
  const project = await makeProject("lost-project", origin);

  const result = await cliRunner(join(tmp, "lost-home"))(project, ...INSTALL);

  expect(result.exitCode).toBe(1);
  expect(result.stdout + result.stderr).toContain("beta: cannot fetch blobs");
  expect(await installed(project, "alpha")).toBe("alpha notes one\n");
  expect(await installed(project, "gamma")).toBe("gamma notes one\n");
});

test("content that does not match the lockfile fails only its own skill", async () => {
  const repo = await makeSource("mismatch-source");
  const origin = await makeProject("mismatch-origin");
  await addAll(origin, "mismatch-origin-home", repo);
  const project = await makeProject("mismatch-project", origin);
  const lockPath = join(project, "niksi-lock.json");
  const lock = JSON.parse(await readFile(lockPath, "utf8"));
  lock.skills.beta.integrity = `sha256-${"A".repeat(43)}=`;
  await writeFile(lockPath, JSON.stringify(lock));

  const result = await cliRunner(join(tmp, "mismatch-home"))(project, ...INSTALL);

  expect(result.exitCode).toBe(1);
  expect(result.stdout + result.stderr).toContain("source files do not match niksi-lock.json");
  expect(existsSync(join(project, ".claude", "skills", "beta"))).toBeFalse();
  expect(await installed(project, "alpha")).toBe("alpha notes one\n");
});

test("parallel installs that share one clone cache all land", async () => {
  const repo = await makeSource("parallel-source");
  const origin = await makeProject("parallel-origin");
  await addAll(origin, "parallel-origin-home", repo);
  const cache = join(tmp, "parallel-cache");
  const runs = [1, 2, 3, 4];

  const results = await Promise.all(
    runs.map(async (run) => {
      const project = await makeProject(`parallel-project-${run}`, origin);
      const cli = cliRunner(join(tmp, `parallel-home-${run}`), { XDG_CACHE_HOME: cache });
      return { project, result: await cli(project, ...INSTALL) };
    }),
  );

  for (const { project, result } of results) {
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Fetched 3 skills\n");
    for (const skill of SKILLS)
      expect(await installed(project, skill)).toBe(`${skill} notes one\n`);
  }
});
