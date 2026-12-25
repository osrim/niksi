import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { $ } from "bun";
import { sourceKey } from "../core/install/store.ts";
import {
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

// ESC, a color code that hides text, a C1 code, a carriage return, and a bidi override.
const HOSTILE = "\u001B[2J\u001B[8m\u009B31m\rCR\u202E";
const ESCAPED = "^[[2J^[[8m<U+009B>31m^MCR<U+202E>";
const RAW = ["\u001B[2J", "\u001B[8m", "\u009B", "\rCR", "\u202E"];

const COLOR = { NO_COLOR: undefined, FORCE_COLOR: "3" };

let tmp: string;
let runCli: RunCli;
let runColor: RunCli;
let runTerminal: RunTerminal;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-hostile-text-test-")));
  runCli = cliRunner(tmp);
  runColor = cliRunner(tmp, COLOR);
  runTerminal = terminalRunner(tmp, { ...COLOR, PAGER: "false" });
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const project = async (name: string): Promise<string> => {
  const dir = join(tmp, name);
  await mkdir(join(dir, ".git"), { recursive: true });
  await mkdir(join(dir, ".claude"), { recursive: true });
  return dir;
};

const expectNoRaw = (output: string): void => {
  for (const code of RAW) expect(output).not.toContain(code);
};

const expectSafe = ({ stdout, stderr }: RunResult): void => {
  expectNoRaw(stdout);
  expectNoRaw(stderr);
  expect(stdout + stderr).toContain(ESCAPED);
};

describe("a hostile lockfile", () => {
  type Entry = Record<string, unknown>;
  let entry: Entry;

  beforeAll(async () => {
    const repo = join(tmp, "origin");
    await makeSkill(repo, "alpha");
    await initRepo(repo);
    await commitAll(repo, "one");
    await tagHead(repo, "v1.0.0");
    const dir = await project("record");
    const added = await runCli(dir, "add", pathToFileURL(repo).href, "alpha", "-y");
    expect(added.exitCode).toBe(0);
    entry = JSON.parse(await readFile(join(dir, "niksi-lock.json"), "utf8")).skills.alpha;
  });

  // One entry per field, so an error in one field does not hide another.
  const hostileSkills = (over: Entry = {}): Record<string, Entry> => {
    const missing = `file://${tmp}/missing-${HOSTILE}`;
    return Object.fromEntries(
      Object.entries({
        [`name-${HOSTILE}`]: {},
        source: { source: missing },
        "local-source": {
          source: `local:./gone-${HOSTILE}`,
          commit: undefined,
          branch: undefined,
          tag: undefined,
        },
        branch: { branch: `branch-${HOSTILE}`, tag: undefined },
        path: { path: `path-${HOSTILE}` },
        root: { root: `root-${HOSTILE}` },
        tag: { tag: `tag-${HOSTILE}` },
        pinned: { track: "pin", pinnedAs: `pin-${HOSTILE}`, tag: undefined },
        "copy-path": { copy: true, agents: undefined, copyPath: `copies-${HOSTILE}` },
        review: {
          review: { external: { tool: HOSTILE, version: HOSTILE, result: HOSTILE, findings: 0 } },
        },
      }).map(([name, fields]) => [name, { ...entry, ...fields, ...over }]),
    );
  };

  const hostileProject = async (name: string, over?: Entry): Promise<string> => {
    const dir = await project(name);
    await writeFile(
      join(dir, "niksi-lock.json"),
      JSON.stringify({ lockfileVersion: 2, skills: hostileSkills(over) }),
    );
    return dir;
  };

  test.each([
    "list",
    "install -y",
    "update --all -y",
    "update --check",
    "audit",
    "remove --all -y",
    "disable --all -y",
    "enable --all -y",
  ])("nik %s prints no raw control character", async (command) => {
    const args = command.split(" ");
    const over = args[0] === "enable" ? { disabled: true } : {};
    const slug = command.replaceAll(/\W+/gu, "-");
    expectSafe(await runCli(await hostileProject(`lock-${slug}`, over), ...args));
    expectSafe(await runColor(await hostileProject(`lock-color-${slug}`, over), ...args));
  });

  test.each([
    ["plain", {}],
    ["color", COLOR],
  ])("nik prune prints no raw control character, %s", async (slug, env) => {
    const home = join(tmp, `prune-home-${slug}`);
    const run = cliRunner(home, env);
    const dir = await hostileProject(`lock-prune-${slug}`);
    const store = join(home, "niksi-home", "store");
    const recorded = sourceKey(hostileSkills().source!.source as string);
    for (const source of [recorded, `other-${HOSTILE}`]) {
      await mkdir(join(store, source, `entry-${HOSTILE}@000000000000`), { recursive: true });
    }
    expectSafe(await run(dir, "prune"));

    const locked = join(store, `other-${HOSTILE}`);
    await chmod(locked, 0o500);
    const pruned = await run(dir, "prune", "-y");
    await chmod(locked, 0o755);
    expect(pruned.exitCode).toBe(1);
    expectSafe(pruned);
  });

  test("each hostile field that nik list, install, and remove show reads as escaped text", async () => {
    const dir = await hostileProject("lock-rows");

    const { stdout: listed } = await runCli(dir, "list");
    for (const value of ["name-", "missing-", "gone-", "tag-", "pin-", "copies-"]) {
      expect(listed).toContain(`${value}${ESCAPED}`);
    }
    const { stderr: installed } = await runCli(dir, "install", "-y");
    expect(installed).toContain(`source: cannot reach file://${tmp}/missing-${ESCAPED}`);
    const { stdout: removed } = await runCli(dir, "remove", "--all", "-y");
    expect(removed).toContain(`copy-path: removed from copies-${ESCAPED}/copy-path`);
  });
});

describe("a hostile source", () => {
  // Git allows C1 codes and bidi overrides in a ref name, but no ASCII control character.
  const REF = "rel\u009B31m\u202E";
  const ESCAPED_REF = "rel<U+009B>31m<U+202E>";
  const DOWN = "\u001B[B";
  const NAME = `bad-${HOSTILE}`;
  const APPROVE = "--dangerous-skip-critical-approval";
  let repo: string;
  let url: string;

  const writeSkill = async (text: string): Promise<void> => {
    const dir = join(repo, "skills", NAME);
    await mkdir(dir, { recursive: true });
    const yaml = JSON.stringify(HOSTILE);
    await writeFile(
      join(dir, "SKILL.md"),
      `---\ndescription: ${yaml}\nallowed-tools: ${yaml}\n---\nUse /helper.\n${text}\n`,
    );
    const code = "Fix it:\n\n```sh\nchmod 777 /etc\n```\n";
    await writeFile(join(dir, `fix-${HOSTILE}.md`), `${code}${text}\n`);
    await writeFile(join(dir, `run-${HOSTILE}.sh`), `#!/bin/sh\necho ${text}\n`);
    await chmod(join(dir, `run-${HOSTILE}.sh`), 0o755);
  };

  beforeAll(async () => {
    repo = join(tmp, "hostile-origin");
    url = pathToFileURL(repo).href;
    await writeSkill("one");
    await makeSkill(join(repo, "skills"), "helper");
    await initRepo(repo);
    await $`git -C ${repo} symbolic-ref HEAD ${`refs/heads/main-${REF}`}`.quiet();
    await commitAll(repo, "one");
    await tagHead(repo, REF);
  });

  test("the review, the hints, and the recap of nik add print no raw control character", async () => {
    for (const [index, args] of [
      ["--all", "-y"],
      ["--all", "-y", "--verbose", APPROVE],
      [NAME, "-y", APPROVE],
      ["--all", "-y", "--copy", "--path", `out-${HOSTILE}`, APPROVE],
      ["no-such-skill"],
      ["--list"],
      ["-p"],
    ].entries()) {
      expectSafe(await runCli(await project(`add-${index}`), "add", url, ...args));
      expectSafe(await runColor(await project(`add-color-${index}`), "add", url, ...args));
    }
    const dir = await project("add-text");
    const { stdout, stderr } = await runCli(dir, "add", url, NAME, "-y", APPROVE);
    expect(stdout).toContain(`description: ${ESCAPED}`);
    expect(stdout).toContain(`fix-${ESCAPED}.md:4  chmod 777 /etc`);
    expect(stdout).toContain(`run-${ESCAPED}.sh (`);
    expect(stdout).toMatch(/Added @ [0-9a-f]{8}: bad-\^\[\[2J/u);
    expect(stderr).toContain(`bad-${ESCAPED} mentions helper at SKILL.md:5. Not installed.`);
  });

  test("a hostile ref prints escaped in nik add, nik list, and nik update", async () => {
    const dir = await project("ref");
    const added = await runCli(dir, "add", `${url}@${REF}`, "helper", "-y");
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toContain(`Added @ ${ESCAPED_REF}: helper`);
    const listed = await runCli(dir, "list");
    expect(listed.stdout).toContain(`helper  ${ESCAPED_REF}`);
    const updated = await runCli(dir, "update", "helper", "-y");
    const unknown = await runCli(dir, "add", `${url}@nope${REF}`, "-y");
    expect(unknown.stderr).toContain(`nope${ESCAPED_REF}`);
    for (const { stdout, stderr } of [added, listed, updated, unknown]) {
      expectNoRaw(stdout + stderr);
    }
  });

  test("the pickers and questions of a terminal print no raw control character", async () => {
    const dir = await project("terminal");
    const added = await runTerminal(
      dir,
      [
        { on: "agents?", send: "\r" },
        { on: "Select skills to add", send: ` ${DOWN} \r` },
        { on: "Install it?", send: `${DOWN}${DOWN}\r` },
        // Clack prints an answered question again, so wait for the paged files before the next one.
        { on: "==> bad-", send: "" },
        { on: "Install it?", send: `${DOWN}\r` },
        { on: "Add 2 skills?", send: "\r" },
      ],
      "add",
      url,
      "-p",
    );
    expect(added.exitCode).toBe(0);
    expectNoRaw(added.stdout);
    expect(added.stdout).toContain(ESCAPED);

    await writeSkill("two");
    await commitAll(repo, "two");
    const updated = await runTerminal(
      dir,
      [
        { on: "Select skills to update", send: " \r" },
        { on: "Update 2 skills?", send: "\r" },
      ],
      "update",
    );
    expect(updated.exitCode).toBe(0);
    expectNoRaw(updated.stdout);
    expect(updated.stdout).toContain(ESCAPED);

    const removed = await runTerminal(
      dir,
      [
        { on: "Select skills to remove", send: " \r" },
        { on: "(project)?", send: "\u001B[D\r" },
      ],
      "remove",
    );
    expect(removed.exitCode).toBe(0);
    expectNoRaw(removed.stdout);
    expect(removed.stdout).toContain(ESCAPED);
  });

  test("nik update prints a changed skill with no raw control character", async () => {
    const dirs = [await project("update"), await project("update-color")] as const;
    for (const dir of dirs) await runCli(dir, "add", url, "--all", "-y", APPROVE);
    await writeSkill("three");
    await commitAll(repo, "three");
    expectSafe(await runCli(dirs[0], "update", "--check"));
    expectSafe(await runCli(dirs[0], "update", "--all", "-y", "--verbose", APPROVE));
    expectSafe(await runColor(dirs[1], "update", "--all", "-y", APPROVE));
  });

  test("nik adopt and the scan of the GitHub Action print no raw control character", async () => {
    const dir = await project("adopt");
    await makeSkill(join(dir, ".claude", "skills"), "placeholder");
    await mkdir(join(dir, ".claude", "skills", NAME));
    await writeFile(join(dir, ".claude", "skills", NAME, "SKILL.md"), "# hi\n");
    expectSafe(await runCli(dir, "adopt", "nope"));
    expectSafe(await runColor(dir, "adopt", "--all", "-y"));
    expectSafe(await runColor(dir, "__scan-source", repo));
  });
});

describe("error text", () => {
  test("a parser, a file system call, and Git print no raw control character", async () => {
    const dir = await project(`errors-${HOSTILE}`);
    const lock = join(dir, "niksi-lock.json");
    const config = join(dir, "niksi.json");
    const skills = (entry: unknown): string =>
      JSON.stringify({ lockfileVersion: 2, skills: { [HOSTILE]: entry } });

    await writeFile(lock, skills({ source: "local:.", track: HOSTILE }));
    expectSafe(await runColor(dir, "list"));
    await writeFile(lock, `{"a": ${HOSTILE}`);
    expectSafe(await runColor(dir, "list"));
    await rm(lock);
    await writeFile(config, `{"a": ${HOSTILE}`);
    expectSafe(await runColor(dir, "install"));
    await rm(config);

    await makeSkill(join(tmp, "plain-source"), "plain");
    await chmod(dir, 0o500);
    const denied = await runColor(dir, "add", join(tmp, "plain-source"), "-y");
    await chmod(dir, 0o755);
    expect(denied.stderr).toContain("permission denied");
    expectSafe(denied);

    expectSafe(await runColor(dir, "add", `file://${tmp}/none-${HOSTILE}`, "-y"));
    expectSafe(await runColor(dir, "add", `./none-${HOSTILE}`, "-y"));
    expectSafe(await runColor(dir, HOSTILE));
    expectSafe(await runColor(dir, "install", HOSTILE));
    expectSafe(await runColor(dir, "list", `--${HOSTILE}`));
  });

  test("a tab or newline in a name or a path stays on one row", async () => {
    const dir = await project("one-row");
    const write = (entry: Record<string, unknown>): Promise<void> =>
      writeFile(
        join(dir, "niksi-lock.json"),
        JSON.stringify({ lockfileVersion: 2, skills: { "a\tb\nc": entry } }),
      );
    const entry = { source: "local:./gone\tx\ny", path: "p\tq\nr", track: "auto" };

    await write(entry);
    const invalid = await runCli(dir, "list");
    expect(invalid.stderr).toContain("niksi-lock.json: a^Ib^Jc: missing integrity\nFix the entry");

    await write({ ...entry, integrity: `sha256-${"A".repeat(43)}=` });
    const installed = await runCli(dir, "install", "-y");
    const reason = "a^Ib^Jc: source no longer has p^Iq^Jr.\n";
    expect(installed.stderr).toContain(`${reason}│  Run nik remove`);
    expect(installed.stdout).toContain(reason);

    const updated = await runCli(dir, "update", "--source", "./no\nsuch", "-y");
    expect(updated.stderr).toMatch(/No recorded skill comes from \S*no\^Jsuch\./u);
  });

  test("a newline in the lockfile of the other scope or in a link target stays on one row", async () => {
    const home = join(tmp, "one-row-home");
    const run = cliRunner(home);
    const dir = await project("one-row-home/project");
    await mkdir(join(home, "niksi-home"));
    const skills = { "a\tb\nc": { source: "local:.", path: "", track: "auto" } };
    await writeFile(
      join(home, "niksi-home", "niksi-lock.json"),
      JSON.stringify({ lockfileVersion: 2, skills }),
    );
    await makeSkill(join(tmp, "plain-source"), "plain");
    const added = await run(dir, "add", join(tmp, "plain-source"), "-y");
    expect(added.stderr).toContain("a^Ib^Jc: missing integrity\n│  Dependency check ignores");

    const target = join(tmp, "one\nrow");
    await makeSkill(target, "pdf");
    await symlink(join(target, "pdf"), join(dir, ".claude", "skills", "pdf"));
    const adopted = await run(dir, "adopt", "pdf", "-y");
    expect(adopted.stdout).toMatch(/pdf: links to \S*one\^Jrow\/pdf\n/u);
  });
});
