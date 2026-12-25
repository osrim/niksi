import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  chmod,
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
  FIXTURE_COMMIT_TIME,
  cli,
  cliEnv,
  cliRunner,
  commitAll,
  initRepo,
  makeSkill,
  type RunCli,
  type RunResult,
} from "../test-cli.ts";
import { readDirFiles } from "../core/skill/files.ts";
import { integrityOf } from "../core/skill/integrity.ts";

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
  processes: number;
  clones: number;
  // A fetch of blobs names them on stdin, and a fetch of refs does not.
  fetches: number;
}

const isBlobFetch = (argv: string[]): boolean => argv.includes("fetch") && argv.includes("--stdin");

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
    processes: calls.length,
    clones: calls.filter((argv) => argv.includes("clone")).length,
    fetches: calls.filter(isBlobFetch).length,
  };
};

// A Git that fails like `message` when it fetches blobs from `repo`, and logs each attempt.
const losingNetwork = async (
  name: string,
  repo: string,
  message = `echo "fatal: unable to access 'https://example.com/': Could not resolve host: example.com"`,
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
    { ${message}; } >&2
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

  const result = await counting("add-home", (run) => run(project, "add", url, ...ADD));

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

  const result = await counting("install-home", (run) => run(project, ...INSTALL));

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

  const result = await counting("gone-home", (run) => run(project, ...INSTALL));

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
  const full = await counting("store-home", (run) => run(offline, ...INSTALL));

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
  const some = await counting("store-home", (run) => run(partial, ...INSTALL));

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

  const result = await counting("copy-other-home", (run) => run(project, "install", "-y"));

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

  const result = await counting("enable-home", (run) =>
    run(project, "enable", "--all", "--agent", "claude", "-y"),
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

  const result = await counting("update-home", (run) => run(project, "update", "--all", "-y"));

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

  const result = await counting("again-home", (run) =>
    run(project, "add", pathToFileURL(repo).href, ...ADD),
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
      const runCli = cliRunner(join(tmp, `parallel-home-${run}`), { XDG_CACHE_HOME: cache });
      return { project, result: await runCli(project, ...INSTALL) };
    }),
  );

  for (const { project, result } of results) {
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Fetched 3 skills\n");
    for (const skill of SKILLS)
      expect(await installed(project, skill)).toBe(`${skill} notes one\n`);
  }
});

// A shell that allows 256 open files, as macOS does by default.
const limitedRunner =
  (home: string, trace: string) =>
  async (cwd: string, ...args: string[]): Promise<RunResult> => {
    const child = Bun.spawn(
      ["sh", "-c", 'ulimit -n 256; exec "$0" "$@"', process.execPath, cli, ...args],
      {
        cwd,
        env: { ...cliEnv(join(tmp, home)), GIT_TRACE2_EVENT: trace },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { exitCode, stdout, stderr };
  };

const runLimited = async (home: string, cwd: string, ...args: string[]) => {
  const trace = await mkdtemp(join(tmp, "trace-"));
  const result = await limitedRunner(home, trace)(cwd, ...args);
  return { ...result, calls: await tracedCalls(trace) };
};

test("several hundred skills need few Git processes and few open files", async () => {
  const many = Array.from({ length: 300 }, (_, index) => `skill-${index}`);
  const repo = await makeSource("many-source", many);
  const project = await makeProject("many-project");
  const url = pathToFileURL(repo).href;
  const added = await runLimited("many-home", project, "add", url, ...ADD);
  expect(added.stderr).toBe("");
  expect(added.exitCode).toBe(0);
  expect(added.calls.filter(isBlobFetch)).toHaveLength(2);
  expect(added.calls.length).toBeLessThan(60);

  const fresh = await makeProject("many-fresh", project);
  const restored = await runLimited("many-other-home", fresh, ...INSTALL);
  expect(restored.exitCode).toBe(0);
  expect(restored.calls.filter(isBlobFetch)).toHaveLength(1);
  expect(restored.calls.length).toBeLessThan(60);

  const again = await runLimited("many-other-home", project, "add", url, ...ADD);
  expect(again.exitCode).toBe(0);
  expect(again.stdout).toContain("Checked 300 installed skills");
}, 60_000);

test("add --all fetches changed, unchanged, and new skills of a source at once", async () => {
  const repo = await makeSource("mixed-source", ["alpha", "beta"]);
  const project = await makeProject("mixed-project");
  await addAll(project, "mixed-origin-home", repo);
  await writeSkills(repo, ["alpha", "beta", "gamma", "delta"], "two");
  await commitAll(repo, "two");
  const url = pathToFileURL(repo).href;

  for (const [home, selection] of [
    ["mixed-all-home", ["--all"]],
    ["mixed-names-home", ["alpha", "beta", "gamma", "delta"]],
  ] as const) {
    const copy = await makeProject(`${home}-project`, project);
    const result = await counting(home, (run) =>
      run(copy, "add", url, ...selection, "-p", "--agent", "claude", "-y"),
    );

    expect(result.exitCode).toBe(0);
    expect(result.fetches).toBe(2);
    for (const skill of ["alpha", "beta", "gamma", "delta"]) {
      expect(await installed(copy, skill)).toBe(`${skill} notes two\n`);
    }
  }
});

test("a commit the source lost is looked up once, and fails only its own skills", async () => {
  const repo = await makeSource("rewritten-source");
  const origin = await makeProject("rewritten-origin");
  await addAll(origin, "rewritten-origin-home", repo);
  await rm(join(repo, ".git"), { recursive: true });
  await initRepo(repo);
  await $`git -C ${repo} config uploadpack.allowFilter true`.quiet();
  await writeSkills(repo, ["delta"], "one");
  await commitAll(repo, "unrelated");
  await cliRunner(join(tmp, "rewritten-origin-home"))(
    origin,
    "add",
    pathToFileURL(repo).href,
    "delta",
    "-p",
    "--agent",
    "claude",
    "-y",
  );
  const lock = JSON.parse(await readFile(join(origin, "niksi-lock.json"), "utf8"));
  expect(lock.skills.delta.commit).not.toBe(lock.skills.alpha.commit);
  const lookups = async (skills: string[]) => {
    const name = `rewritten-${skills.length}`;
    const project = await makeProject(name);
    const kept = Object.fromEntries(skills.map((skill) => [skill, lock.skills[skill]]));
    await writeFile(join(project, "niksi-lock.json"), JSON.stringify({ ...lock, skills: kept }));
    return { project, ...(await counting(`${name}-home`, (run) => run(project, ...INSTALL))) };
  };

  const one = await lookups(["alpha", "delta"]);
  const three = await lookups(["alpha", "beta", "gamma", "delta"]);

  expect(three.exitCode).toBe(1);
  expect(three.fetches).toBe(one.fetches);
  expect(three.stdout).toContain("Fetched 1 of 4 skills");
  expect(await installed(three.project, "delta")).toBe("delta notes one\n");
  for (const skill of SKILLS) {
    expect(three.stdout + three.stderr).toContain(
      `${skill}: nothing to install: skill has no files`,
    );
  }
});

test("a file the source cannot read fails only its own skill, and is asked for once more", async () => {
  const repo = await makeSource("unreadable-source");
  const origin = await makeProject("unreadable-origin");
  await addAll(origin, "unreadable-origin-home", repo);
  const project = await makeProject("unreadable-project", origin);
  const oid = (await $`git -C ${repo} rev-parse HEAD:skills/beta/notes.md`.text()).trim();
  await chmod(join(repo, ".git", "objects", oid.slice(0, 2), oid.slice(2)), 0o000);

  const result = await counting("unreadable-home", (run) => run(project, ...INSTALL));

  expect(result.exitCode).toBe(1);
  // The batch, then one for each skill alone.
  expect(result.fetches).toBe(4);
  expect(result.stdout).toContain("Fetched 2 of 3 skills");
  expect(result.stdout + result.stderr).toContain("beta: cannot fetch blobs");
  expect(result.stdout + result.stderr).not.toContain("authentication failed");
  expect(await installed(project, "alpha")).toBe("alpha notes one\n");
  expect(await installed(project, "gamma")).toBe("gamma notes one\n");
});

test.each([
  ["LC_ALL", { LC_ALL: "fr_FR.UTF-8" }],
  ["LANGUAGE", { LANG: "en_US.UTF-8", LANGUAGE: "fr" }],
])("a source is tried once under a translated %s", async (name, locale) => {
  const cut = await makeSource(`translated-${name}`);
  const origin = await makeProject(`translated-${name}-origin`);
  await addAll(origin, `translated-${name}-origin-home`, cut);
  const project = await makeProject(`translated-${name}-project`, origin);
  // Answers in French unless the caller fixed the locale, as Git with its translations does.
  const { env, attempts } = await losingNetwork(
    `translated-${name}`,
    cut,
    `if [ "$LC_ALL" = C ]; then echo "fatal: unable to connect to example.com:"; else echo "fatal : impossible de se connecter à example.com :"; fi`,
  );

  const result = await cliRunner(join(tmp, `translated-${name}-home`), { ...env, ...locale })(
    project,
    ...INSTALL,
  );

  expect(result.exitCode).toBe(1);
  expect(await attempts()).toBe(1);
  expect(result.stdout + result.stderr).toContain("alpha: cannot fetch blobs (connection failed)");
});

// macOS can't write a name that is not UTF-8 to disk, so these files exist in Git alone.
const commitIndexed = async (repo: string, blob: string, paths: Buffer[][]): Promise<void> => {
  const oid = (await $`git -C ${repo} rev-parse ${blob}`.text()).trim();
  const records = paths.flatMap((path) => [Buffer.from(`100644 ${oid}\t`), ...path, Buffer.of(0)]);
  await $`git -C ${repo} update-index -z --index-info < ${Buffer.concat(records)}`.quiet();
  await $`git -C ${repo} -c commit.gpgsign=false -c user.email=t@example.com -c user.name=t commit -q -m names`
    .env({ ...process.env, GIT_COMMITTER_DATE: `@${FIXTURE_COMMIT_TIME} +0000` })
    .quiet();
};

describe("paths that Git or niksi can't read", () => {
  const HEALTHY = ["good", "magic", "fine"];
  const RECORDED = { good: "good", magic: ":(foo)bad", fine: "fine", broken: "broken" };
  let repo: string;

  const write = async (version: string): Promise<void> => {
    // Git reads `:(foo)bad` as a pattern unless it is told not to.
    for (const [skill, dir] of Object.entries(RECORDED)) {
      await mkdir(join(repo, dir), { recursive: true });
      const manifest = `---\nname: ${skill}\ndescription: test\n---\n${version}\n`;
      await writeFile(join(repo, dir, "SKILL.md"), manifest);
      await writeFile(join(repo, dir, "notes.md"), `${skill} notes ${version}\n`);
    }
    await commitAll(repo, version);
    await commitIndexed(
      repo,
      "HEAD:good/notes.md",
      ["docs/", "broken/"].map((dir) => [Buffer.from(dir), Buffer.of(0xff)]),
    );
  };

  const expectHealthy = async (root: string, version: string): Promise<void> => {
    for (const skill of HEALTHY) {
      expect(await installed(root, skill)).toBe(`${skill} notes ${version}\n`);
    }
  };

  // Each command gets its own copy, so none depends on what another one did.
  const recorded = async (name: string, dirs: Record<string, string>): Promise<string> => {
    const commit = (await $`git -C ${repo} rev-parse HEAD`.text()).trim();
    const skills: Record<string, unknown> = {};
    for (const [skill, path] of Object.entries(dirs)) {
      const files = await readDirFiles(join(repo, path)).catch(() => []);
      skills[skill] = {
        source: pathToFileURL(repo).href,
        path,
        commit,
        branch: "main",
        track: "auto",
        integrity: integrityOf(files),
        agents: ["claude"],
      };
    }
    const root = await makeProject(name);
    await writeFile(join(root, "niksi-lock.json"), JSON.stringify({ lockfileVersion: 2, skills }));
    return root;
  };

  beforeAll(async () => {
    repo = join(tmp, "paths-source");
    await mkdir(repo);
    await initRepo(repo);
    await $`git -C ${repo} config uploadpack.allowFilter true`.quiet();
    await write("one");
  });

  test("add --list shows every skill of a source that holds a broken one", async () => {
    const project = await makeProject("list-invalid");
    const run = cliRunner(join(tmp, "list-invalid-home"));
    const listed = await run(project, "add", pathToFileURL(repo).href, "--list");
    expect(listed.exitCode).toBe(0);
    expect(listed.stderr).toBe("");
    for (const skill of Object.keys(RECORDED)) {
      expect(listed.stdout).toMatch(new RegExp(`^│    ${skill} +test$`, "mu"));
    }
  });

  test("add lands the healthy skills and fails the broken one", async () => {
    const project = await makeProject("paths-project");
    const result = await counting("paths-home", (run) =>
      run(project, "add", pathToFileURL(repo).href, ...ADD),
    );

    expect(result.exitCode).toBe(1);
    expect(result.fetches).toBe(2);
    expect(result.stdout).toContain("Fetched 3 of 4 skills");
    expect(result.stdout + result.stderr).toMatch(
      /broken: a path at [0-9a-f]+ is not valid UTF-8/u,
    );
    await expectHealthy(project, "one");
    expect(existsSync(join(project, ".claude", "skills", "broken"))).toBeFalse();
  });

  test("install restores the healthy skills beside a broken and an impossible path", async () => {
    const fresh = await recorded("paths-fresh", { ...RECORDED, stale: "../stale" });

    const result = await counting("paths-fresh-home", (run) => run(fresh, ...INSTALL));

    expect(result.exitCode).toBe(1);
    expect(result.fetches).toBe(1);
    expect(result.stdout).toContain("Fetched 3 of 5 skills");
    await expectHealthy(fresh, "one");
    for (const skill of ["broken", "stale"]) {
      expect(existsSync(join(fresh, ".claude", "skills", skill))).toBeFalse();
    }
  });

  test("update finds the unchanged skill, then updates the healthy ones", async () => {
    const project = await recorded("paths-update", RECORDED);
    const run = cliRunner(join(tmp, "paths-update-home"));
    const check = JSON.parse((await run(project, "update", "--check", "--json")).stdout);
    expect(check.skills.find(({ name }: { name: string }) => name === "magic").verdict).toBe(
      "up-to-date",
    );
    await write("two");

    const result = await counting("paths-update-home", (cliRun) =>
      cliRun(project, "update", "--all", "-y"),
    );

    expect(result.exitCode).toBe(1);
    expect(result.stdout + result.stderr).toMatch(
      /broken: a path at [0-9a-f]+ is not valid UTF-8/u,
    );
    await expectHealthy(project, "two");
    expect(existsSync(join(project, ".claude", "skills", "broken"))).toBeFalse();
  });
});

const losingLater = async (name: string, cached = ["alpha"]) => {
  const repo = await makeSource(`${name}-source`);
  const project = await makeProject(`${name}-project`);
  const url = pathToFileURL(repo).href;
  const home = join(tmp, `${name}-home`);
  const first = ["add", url, ...cached, "-p", "--agent", "claude", "-y"];
  expect((await cliRunner(home)(project, ...first)).exitCode).toBe(0);
  return { repo, project, url, home, ...(await losingNetwork(name, repo)) };
};

describe("a source that is lost after its first skill is cached", () => {
  test.each([
    ["all", ["--all"]],
    ["names", SKILLS],
  ])("add asks it once with %s", async (selection, args) => {
    const { project, url, home, env, attempts } = await losingLater(`lost-add-${selection}`);

    const result = await cliRunner(home, env)(
      project,
      "add",
      url,
      ...args,
      "-p",
      "--agent",
      "claude",
      "-y",
    );

    expect(result.exitCode).toBe(1);
    expect(await attempts()).toBe(1);
    expect(result.stdout + result.stderr).toContain("cannot fetch blobs (host not found)");
  });

  test("install asks it once and restores the cached skill", async () => {
    const { repo, project, home, env, attempts } = await losingLater("lost-install");
    const origin = await makeProject("lost-install-origin");
    await addAll(origin, "lost-install-origin-home", repo);
    const fresh = await makeProject("lost-install-fresh", origin);
    await rm(join(home, "niksi-home"), { recursive: true });

    const result = await cliRunner(home, env)(fresh, ...INSTALL);

    expect(result.exitCode).toBe(1);
    expect(await attempts()).toBe(1);
    expect(result.stdout).toContain("Fetched 1 of 3 skills");
    expect(await installed(fresh, "alpha")).toBe("alpha notes one\n");
    expect(await installed(project, "alpha")).toBe("alpha notes one\n");
  });

  test("update asks it once, also for the report on missing dependencies", async () => {
    const { repo, project, home, env, attempts } = await losingLater("lost-update", [
      "alpha",
      "gamma",
    ]);
    await writeSkills(repo, ["alpha", "gamma"], "two");
    await makeSkill(join(repo, "skills"), "alpha", "Run the `/beta` skill first.\n");
    await commitAll(repo, "two");
    // Holds the new files of alpha, but not the other manifests of that commit.
    const clones = join(home, ".cache", "niksi", "repos");
    const clone = join(clones, (await readdir(clones))[0]!);
    await writeSkills(repo, ["beta"], "three");
    await commitAll(repo, "three");
    await $`git -C ${clone} fetch -q origin`.quiet();
    for (const file of ["SKILL.md", "notes.md"]) {
      await $`git -C ${clone} cat-file -p origin/main:skills/alpha/${file}`.quiet();
    }

    const result = await cliRunner(home, env)(project, "update", "--all", "-y");

    expect(await attempts()).toBe(1);
    expect(result.exitCode).toBe(1);
    expect(result.stdout + result.stderr).toContain("gamma: cannot fetch blobs (host not found)");
    expect(await installed(project, "alpha")).toBe("alpha notes two\n");
  });
});

test("add stops when a manifest has a path that is not UTF-8, and installs no example instead", async () => {
  const repo = join(tmp, "manifest-source");
  await makeSkill(join(repo, "examples"), "sample");
  await writeFile(join(repo, "README.md"), "readme\n");
  await initRepo(repo);
  const commit = await commitAll(repo, "one");
  await commitIndexed(repo, `${commit}:examples/sample/SKILL.md`, [
    [Buffer.from("skills/odd-"), Buffer.of(0xff), Buffer.from("/SKILL.md")],
  ]);
  const project = await makeProject("manifest-project");

  const result = await cliRunner(join(tmp, "manifest-home"))(
    project,
    "add",
    pathToFileURL(repo).href,
    ...ADD,
  );

  expect(result.exitCode).toBe(1);
  expect(result.stdout + result.stderr).toMatch(/a path at [0-9a-f]+ is not valid UTF-8/u);
  expect(existsSync(join(project, "niksi-lock.json"))).toBeFalse();
  expect(existsSync(join(project, ".claude"))).toBeFalse();
});
