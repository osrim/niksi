import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { shellWord } from "../core/shell-word.ts";
import {
  cli,
  cliEnv,
  cliRunner,
  commitAll,
  initRepo,
  makeSkill,
  tagHead,
  terminalRunner,
  type RunCli,
  type RunResult,
  type RunTerminal,
} from "../test-cli.ts";

const LONG = "Ask which skill or flow fits your situation. A router over every skill here.";

let tmp: string;
let url: string;
let runCli: RunCli;
let runTerminal: RunTerminal;

const describeSkill = async (root: string, name: string, description: string): Promise<void> => {
  await mkdir(join(root, name), { recursive: true });
  await writeFile(
    join(root, name, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n# ${name}\n`,
  );
};

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-add-list-test-")));
  runCli = cliRunner(tmp);
  runTerminal = terminalRunner(tmp);
  const repo = join(tmp, "origin");
  url = pathToFileURL(repo).href;
  await makeSkill(join(repo, "skills"), "early");
  await initRepo(repo);
  await commitAll(repo, "one");
  await tagHead(repo, "v1.0.0");
  await describeSkill(join(repo, "skills"), "ask", LONG);
  await describeSkill(join(repo, "skills"), "code-review", "Review the changes.");
  await commitAll(repo, "two");
  await tagHead(repo, "v2.0.0");
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const freshProject = async (name: string): Promise<string> => {
  const dir = join(tmp, name);
  await mkdir(join(dir, ".git"), { recursive: true });
  return dir;
};

// Of the cache, only what nik keeps besides its clones counts: Bun has a cache of its own there.
const isLasting = (path: string): boolean =>
  path.startsWith(".cache")
    ? path.startsWith(".cache/niksi/") && !path.startsWith(".cache/niksi/repos")
    : path.startsWith(".") || path.startsWith("niksi-home");

const writtenAtHome = async (): Promise<string[]> =>
  (await readdir(tmp, { recursive: true })).filter(isLasting);

const written = async (project: string): Promise<string[]> => [
  ...(await readdir(project, { recursive: true })),
  ...(await writtenAtHome()),
];

const snapshot = async (dir: string): Promise<string[]> => {
  const names = (await readdir(dir, { recursive: true })).toSorted();
  const kept = names.filter((name) => !name.startsWith(".cache") || isLasting(name));
  return Promise.all(kept.map(async (name) => `${name} ${(await lstat(join(dir, name))).mtimeMs}`));
};

test("add --list prints every skill with its description, writes nothing, and exits 0", async () => {
  const project = await freshProject("piped");

  const { exitCode, stdout, stderr } = await runCli(project, "add", url, "--list");

  expect(exitCode).toBe(0);
  expect(stderr).toBe("");
  expect(stdout).toContain(" @ v2.0.0: 3 skills\n");
  expect(stdout).toContain(
    [
      `│    ask          ${LONG}`,
      "│    code-review  Review the changes.",
      "│    early        test",
      "",
    ].join("\n"),
  );
  expect(stdout).not.toContain("Using project scope");
  expect(stdout).not.toContain("Linking to");
  expect(await written(project)).toEqual([".git"]);
});

test("add --list asks nothing in a terminal, and cuts a long description", async () => {
  const project = await freshProject("terminal");

  const { exitCode, stdout } = await runTerminal(project, [], "add", url, "--list");

  expect(exitCode).toBe(0);
  expect(stdout).toContain(
    "ask          Ask which skill or flow fits your situation. A router over…",
  );
  expect(stdout).toContain("code-review  Review the changes.");
  expect(stdout).not.toContain("Add where?");
  expect(await written(project)).toEqual([".git"]);
});

test("add --list runs ssh in batch mode, so ssh fails instead of asking for a passphrase", async () => {
  const log = join(tmp, "ssh-args.log");
  const fakeSsh = join(tmp, "fake-ssh");
  await writeFile(fakeSsh, `#!/bin/sh\necho "$@" >> ${log}\nexit 255\n`);
  await chmod(fakeSsh, 0o755);
  const run = cliRunner(join(tmp, "ssh-home"), { GIT_SSH_COMMAND: `${fakeSsh} -o BatchMode=no` });

  const result = await run(await freshProject("ssh"), "add", "git@example.invalid:o/r", "--list");

  expect(result.exitCode).toBe(1);
  const calls = (await readFile(log, "utf8")).split("\n").filter(Boolean);
  expect(calls.length).toBeGreaterThan(0);
  // ssh keeps the first value of an option, so the user's BatchMode=no doesn't apply.
  for (const call of calls) expect(call).toStartWith("-o BatchMode=yes -o BatchMode=no ");
});

test.each([["--list"], ["-p"]])(
  "add %s without a terminal prints one row per skill, whatever its description holds",
  async (flag) => {
    const project = await freshProject(`rows${flag}`);
    const long = "Plan the work, then do it. ".repeat(200).trim();
    await describeSkill(join(project, "kit"), "a-long", long);
    await describeSkill(join(project, "kit"), "b-lines", "One.\r\n\n  - Two.\n\tThree.\n");
    await describeSkill(join(project, "kit"), "c-codes", "Red\u001B[31m\u0085next\u202Eend");

    const run = cliRunner(join(tmp, `rows-home${flag}`));
    const { stdout } = await run(project, "add", "./kit", flag);

    expect(stdout.split("\n").filter((line) => line.startsWith("│    "))).toEqual([
      `│    a-long   ${long}`,
      "│    b-lines  One. - Two. Three.",
      "│    c-codes  Red^[[31m<U+0085>next<U+202E>end",
    ]);
  },
);

// Returns the source path of every skill that the command installed.
const paste = async (project: string, command: string): Promise<string[]> => {
  const words = [process.execPath, cli].map(shellWord).join(" ");
  const child = Bun.spawn(["sh", "-c", command.replace(/^nik/u, words)], {
    cwd: project,
    env: cliEnv(join(tmp, "paste-home")),
    stdout: "ignore",
    stderr: "ignore",
  });
  await child.exited;
  const lock = await readFile(join(project, "niksi-lock.json"), "utf8").catch(() => "{}");
  const skills: Record<string, { path: string }> = JSON.parse(lock).skills ?? {};
  return Object.values(skills).map(({ path }) => path);
};

describe("what add --list prints works when pasted", () => {
  test("each first column selects exactly its own skill", async () => {
    const project = await freshProject("round-trip");
    const paths = ["one group/pdf", "two/pdf", "A^IB/pdf", "--all", "docs", "it's", "=ls"];
    const source = join(tmp, "round-trip-kit");
    for (const path of paths) {
      await mkdir(join(source, path), { recursive: true });
      await writeFile(join(source, path, "SKILL.md"), `---\ndescription: at ${path}\n---\n`);
    }

    await mkdir(join(source, "A\tB/pdf"), { recursive: true });
    await writeFile(join(source, "A\tB/pdf/SKILL.md"), "---\ndescription: at a tab\n---\n");

    const listed = await runCli(project, "add", source, "--list");

    expect(listed.stdout).not.toContain("at a tab");
    expect(listed.stdout).toContain(
      "●  1 skill can't be added by name, because its path has a control character:\n│    A^IB/pdf\n",
    );
    const rows = [...listed.stdout.matchAll(/^│ {4}(?<word>.+?) +at (?<path>.+)$/gmu)];
    expect(rows.map((row) => row.groups!.path).toSorted()).toEqual(paths.toSorted());
    for (const [index, { groups }] of rows.entries()) {
      const added = await paste(
        await freshProject(`round-trip-${index}`),
        `nik add ${source} ${groups!.word} -p --copy --agent claude -y`,
      );
      // A lockfile path has no leading slash.
      expect(added).toEqual([join(source, groups!.path!).slice(1)]);
    }
  });

  test("so do the names in the errors of a wrong and a shared name", async () => {
    const project = await freshProject("refused");
    for (const path of ["one group/pdf", "two/pdf", "--all"]) {
      await mkdir(join(project, "kit", path), { recursive: true });
      await writeFile(join(project, "kit", path, "SKILL.md"), "---\ndescription: test\n---\n");
    }
    const run = cliRunner(join(tmp, "refused-home"));
    const wrong = await run(project, "add", "./kit", "zzz", "-g", "--agent", "claude", "-y");
    expect(wrong.stderr).toContain("Skills: ./--all, 'one group/pdf', two/pdf");
    const shared = await run(project, "add", "./kit", "pdf", "-g", "--agent", "claude", "-y");
    expect(shared.stderr).toContain("Pass a path:\n│    'one group/pdf'\n│    two/pdf");
  });

  test.each([["-p"], ["-g"]])("the last line keeps %s", async (scope) => {
    const { stdout } = await runCli(
      await freshProject(`hint${scope}`),
      "add",
      url,
      "--list",
      scope,
    );
    expect(stdout).toContain(`└  Add skills with \`nik add ${url} <skill>... ${scope}\`.\n`);
  });
});

test("add --list never opens a login prompt of Git, and still asks a credential helper", async () => {
  const log = join(tmp, "asked.log");
  const stub = async (name: string, says: string): Promise<string> => {
    const path = join(tmp, name);
    await writeFile(path, `#!/bin/sh\necho "${says}" >> '${log}'\nexit 1\n`);
    await chmod(path, 0o755);
    return path;
  };
  const askpass = await stub("askpass", "askpass");
  const helper = await stub("helper", "helper $1 $GCM_INTERACTIVE");
  const server = Bun.serve({
    port: 0,
    fetch: () =>
      new Response("", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="x"' } }),
  });
  const listFrom = async (base: string): Promise<RunResult> => {
    const run = cliRunner(join(tmp, "askpass-home"), {
      GIT_ASKPASS: askpass,
      SSH_ASKPASS: askpass,
      GIT_SSH_COMMAND: "false",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_COUNT: "4",
      GIT_CONFIG_KEY_0: `url.${base}.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://niksi-test.invalid/",
      GIT_CONFIG_KEY_1: "core.askPass",
      GIT_CONFIG_VALUE_1: askpass,
      GIT_CONFIG_KEY_2: "credential.helper",
      GIT_CONFIG_VALUE_2: helper,
      // Git also applies this to the SSH address of the retry, which then asks over HTTP.
      GIT_CONFIG_KEY_3: `url.${base}.insteadOf`,
      GIT_CONFIG_VALUE_3: "git@niksi-test.invalid:",
    });
    const project = await freshProject("askpass-project");
    return run(project, "add", "https://niksi-test.invalid/origin", "--list");
  };
  const asked = async (): Promise<string[]> => {
    const lines = (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean);
    await rm(log, { force: true });
    return lines;
  };
  const locked = `http://127.0.0.1:${server.port}/`;
  try {
    const cloning = await listFrom(locked);
    expect(cloning.exitCode).toBe(1);
    expect(cloning.stderr).toContain("a git credential helper that can read them");
    expect(await asked()).toEqual(["helper get never", "helper get never"]);

    expect((await listFrom(`${pathToFileURL(tmp).href}/`)).exitCode).toBe(0);
    const fetching = await listFrom(locked);
    expect(fetching.exitCode).toBe(1);
    const calls = await asked();
    expect(calls.length).toBeGreaterThan(1);
    expect(new Set(calls)).toEqual(new Set(["helper get never"]));
  } finally {
    await server.stop(true);
  }
});

describe("add --list reads", () => {
  test("a pinned ref", async () => {
    const { exitCode, stdout } = await runCli(
      await freshProject("ref"),
      "add",
      `${url}@v1.0.0`,
      "--list",
    );

    expect(exitCode).toBe(0);
    expect(stdout).toContain(" @ v1.0.0: 1 skill\n");
    expect(stdout).toContain("early  test");
    expect(stdout).not.toContain("code-review");
  });

  test("a local directory outside the project, without the question that add asks", async () => {
    const project = await freshProject("local");

    const result = await runCli(project, "add", join(tmp, "origin"), "--list");

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("code-review  Review the changes.");
    expect(await written(project)).toEqual([".git"]);
  });

  test("a skill that shares its name by the path that selects it", async () => {
    const project = await freshProject("shared");
    const source = join(project, "kit");
    await makeSkill(join(source, "a"), "pdf");
    await makeSkill(join(source, "b"), "pdf");

    const { stdout } = await runCli(project, "add", "./kit", "--list");

    expect(stdout).toContain("│    a/pdf  test\n│    b/pdf  test\n");
  });
});

test.each([["-g"], ["-p"]])("add --list %s does not save the scope", async (flag) => {
  const project = await freshProject(`scope${flag}`);

  const result = await runCli(project, "add", url, "--list", flag);

  expect(result.exitCode).toBe(0);
  expect(await written(project)).toEqual([".git"]);
});

test.each([
  { args: ["code-review"], message: "Do not combine --list with skill names." },
  { args: ["--", "code-review"], message: "Do not combine --list with skill names." },
  { args: ["--all"], message: "Do not combine --list with --all." },
  { args: ["-y"], message: "Do not combine --list with --yes." },
  {
    args: ["--dangerous-skip-critical-approval"],
    message: "Do not combine --list with --dangerous-skip-critical-approval.",
  },
  { args: ["--verbose"], message: "Do not combine --list with --verbose." },
  { args: ["--agent", "claude"], message: "Do not combine --list with --agent." },
  { args: ["--copy"], message: "Do not combine --list with --copy." },
  { args: ["--path", "out"], message: "Do not combine --list with --path." },
  { args: ["--min-release-age", "0"], message: "Do not combine --list with --min-release-age." },
  { args: ["-g", "-p"], message: "Pass either -g or -p, not both." },
])("add --list with $args exits 2 before it fetches", async ({ args, message }) => {
  const project = await freshProject("conflicts");

  const result = await runCli(project, "add", "file:///no/such/repository", "--list", ...args);

  expect(result.exitCode).toBe(2);
  expect(result.stderr).toBe(`${message}\nSee \`nik add --help\`.\n`);
  expect(result.stdout).toBe("");
  expect(await written(project)).toEqual([".git"]);
});

test("add --list refuses a skill named in the coordinate", async () => {
  const result = await runCli(await freshProject("named"), "add", "acme/kit/pdf", "--list");

  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain("Do not combine --list with skill names.");
});

const guarded = async (name: string): Promise<string> => {
  const project = await freshProject(name);
  await writeFile(join(project, "niksi.json"), '{"policy":{"sources":{"github":["osrim"]}}}\n');
  return project;
};

describe("policy.sources in niksi.json", () => {
  test("stops add --list before it fetches, also when global scope is the saved choice", async () => {
    const project = await guarded("policy");
    const home = join(tmp, "policy-home");
    await mkdir(join(home, "niksi-home"), { recursive: true });
    await writeFile(join(home, "niksi-home", "config.json"), '{"scope":"global"}\n');

    const result = await cliRunner(home)(project, "add", url, "--list");

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`source ${url} is not allowed by policy.sources in niksi.json`);
    expect(result.stdout).not.toContain("code-review");
    expect(existsSync(join(home, ".cache", "niksi", "repos"))).toBe(false);
  });

  test("does not reach add --list -g", async () => {
    const result = await runCli(await guarded("policy-global"), "add", url, "--list", "-g");

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("code-review");
  });
});

test("add without a terminal prints the skills on stdout before the error that asks for one", async () => {
  const home = join(tmp, "pick-home");
  const project = await freshProject("pick");

  const result = await cliRunner(home)(project, "add", url, "-p", "--agent", "claude");

  expect(result.exitCode).toBe(2);
  expect(result.stdout).toContain(
    `│    ask          ${LONG}\n│    code-review  Review the changes.\n`,
  );
  expect(result.stderr).toContain(
    "nik add needs to know which skills, and there is no terminal to ask.\n│  Pass skill names, owner/repo/skill, or --all.",
  );
  expect(existsSync(join(project, "niksi-lock.json"))).toBe(false);
});

test("add --list leaves an installed skill, its record, and the lockfile as they are", async () => {
  const home = join(tmp, "installed-home");
  const project = await freshProject("installed");
  const run = cliRunner(home);
  for (const scope of ["-p", "-g"]) {
    const added = await run(project, "add", url, "early", scope, "--agent", "claude", "-y");
    expect(added.exitCode).toBe(0);
  }
  const before = [await snapshot(project), await snapshot(home)];

  for (const scope of [[], ["-p"], ["-g"]]) {
    const listed = await run(project, "add", url, "--list", ...scope);
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain("│    early        test\n");
  }

  expect([await snapshot(project), await snapshot(home)]).toEqual(before);
});

test("add without a terminal says which skills are installed already", async () => {
  const home = join(tmp, "held-home");
  const project = await freshProject("held");
  const run = cliRunner(home);
  const added = await run(project, "add", url, "early", "-p", "--agent", "claude", "-y");
  expect(added.exitCode).toBe(0);
  const lock = await readFile(join(project, "niksi-lock.json"), "utf8");

  const result = await run(project, "add", url, "-p", "--agent", "claude");

  expect(result.exitCode).toBe(2);
  expect(result.stdout).toContain("│    early        installed • test\n");
  expect(await readFile(join(project, "niksi-lock.json"), "utf8")).toBe(lock);
});
