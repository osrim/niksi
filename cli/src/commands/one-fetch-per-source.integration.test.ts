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

// Every Git process writes its own trace file, also the ones that Git starts on its own.
const tracedCalls = async (trace: string): Promise<string[][]> => {
  const calls: string[][] = [];
  for (const file of await readdir(trace)) {
    const events = (await readFile(join(trace, file), "utf8")).trim().split("\n");
    const start = events
      .map((line): TraceEvent => JSON.parse(line))
      .find(({ event }) => event === "start");
    calls.push(start?.argv ?? []);
  }
  return calls;
};

interface Counted extends RunResult {
  clones: number;
  // A fetch of blobs names them on stdin, and a fetch of refs does not.
  fetches: number;
}

const counting = async (
  home: string,
  run: (cli: RunCli) => Promise<RunResult>,
  env: Record<string, string> = {},
): Promise<Counted> => {
  const trace = await mkdtemp(join(tmp, "trace-"));
  const result = await run(cliRunner(join(tmp, home), { GIT_TRACE2_EVENT: trace, ...env }));
  const calls = await tracedCalls(trace);
  return {
    ...result,
    clones: calls.filter((argv) => argv.includes("clone")).length,
    fetches: calls.filter((argv) => argv.includes("fetch") && argv.includes("--stdin")).length,
  };
};

// A Git that loses the network when it fetches blobs from `repo`, and logs each attempt.
const losingNetwork = async (
  name: string,
  repo: string,
): Promise<{ env: Record<string, string>; attempts: () => Promise<number> }> => {
  const bin = join(tmp, `${name}-bin`);
  const log = join(bin, "attempts.log");
  await mkdir(bin);
  await writeFile(
    join(bin, "git"),
    `#!/bin/sh
case " $* " in *" --stdin "*)
  if [ "$('${Bun.which("git")}' -C "$2" remote get-url origin)" = '${pathToFileURL(repo).href}' ]; then
    echo attempt >> '${log}'
    echo "fatal: unable to access 'https://example.com/': Could not resolve host: example.com" >&2
    exit 128
  fi;;
esac
exec '${Bun.which("git")}' "$@"
`,
    { mode: 0o755 },
  );
  return {
    env: { PATH: `${bin}:${process.env.PATH}` },
    attempts: async () => (await readFile(log, "utf8")).trim().split("\n").length,
  };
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
  const gone = await makeSource("gone-gone", ["gamma", "delta"]);
  const origin = await makeProject("gone-origin");
  await addAll(origin, "gone-origin-home", here, gone);
  const project = await makeProject("gone-project", origin);
  await rm(gone, { recursive: true });

  const result = await counting("gone-home", (cli) => cli(project, ...INSTALL));

  expect(result.exitCode).toBe(1);
  expect(result.fetches).toBe(1);
  expect(result.clones).toBe(2);
  expect(result.stdout).toContain("Fetched 2 of 4 skills");
  expect(await installed(project, "alpha")).toBe("alpha notes one\n");
  expect(await installed(project, "beta")).toBe("beta notes one\n");
  for (const skill of ["gamma", "delta"]) {
    expect(existsSync(join(project, ".claude", "skills", skill))).toBeFalse();
    expect(result.stdout + result.stderr).toContain(
      `${skill}: cannot reach ${pathToFileURL(gone).href}`,
    );
  }
});

test("install tries a source once when the network fails after the clone", async () => {
  const here = await makeSource("cut-here", ["alpha"]);
  const cut = await makeSource("cut-cut", ["beta", "gamma"]);
  const origin = await makeProject("cut-origin");
  await addAll(origin, "cut-origin-home", here, cut);
  const project = await makeProject("cut-project", origin);
  const { env, attempts } = await losingNetwork("cut", cut);

  const result = await cliRunner(join(tmp, "cut-home"), env)(project, ...INSTALL);

  expect(result.exitCode).toBe(1);
  expect(await attempts()).toBe(1);
  expect(await installed(project, "alpha")).toBe("alpha notes one\n");
  for (const skill of ["beta", "gamma"]) {
    expect(result.stdout + result.stderr).toContain(
      `${skill}: cannot fetch blobs (host not found)`,
    );
  }
});

test("update tries a source once and still updates the skills of the others", async () => {
  const here = await makeSource("part-here", ["alpha", "beta"]);
  const cut = await makeSource("part-cut", ["gamma", "delta", "still"]);
  const project = await makeProject("part-project");
  await addAll(project, "part-origin-home", here, cut);
  await writeSkills(here, ["alpha"], "two");
  await commitAll(here, "two");
  await writeSkills(cut, ["gamma", "delta"], "two");
  await commitAll(cut, "two");
  const { env, attempts } = await losingNetwork("part", cut);

  const result = await cliRunner(join(tmp, "part-home"), env)(project, "update", "--all", "-y");

  expect(result.exitCode).toBe(1);
  expect(await attempts()).toBe(1);
  expect(await installed(project, "alpha")).toBe("alpha notes two\n");
  expect(await installed(project, "gamma")).toBe("gamma notes one\n");
  for (const skill of ["gamma", "delta", "still"]) {
    expect(result.stdout + result.stderr).toContain(
      `${skill}: cannot fetch blobs (host not found)`,
    );
  }
  expect(result.stdout).toContain("Updated 2 of 5 skills");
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
  expect(result.stdout).toContain("- alpha notes one");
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
