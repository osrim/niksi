import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  cli,
  cliEnv,
  cliRunner,
  makeSkill,
  spawnTerminal,
  terminalRunner,
  type RunCli,
  type RunTerminal,
} from "../test-cli.ts";
import { captureEnv } from "../test-env.ts";

let tmp: string;
let runCli: RunCli;
let runTerminal: RunTerminal;
const restoreEnv = captureEnv("HOME", "NIKSI_HOME");

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-path-cli-test-")));
  process.env.HOME = tmp;
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  runCli = cliRunner(tmp);
  runTerminal = terminalRunner(tmp);
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

test("add --copy --path writes every skill below the destination root and records no agents", async () => {
  const project = join(tmp, "add-project");
  const source = join(tmp, "add-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "alpha");
  await makeSkill(source, "beta");

  const result = await runCli(
    project,
    "add",
    source,
    "--copy",
    "--path",
    "./custom-directory",
    "--all",
    "--yes",
  );

  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(await readFile(join(project, "custom-directory", "alpha", "SKILL.md"), "utf8")).toContain(
    "name: alpha",
  );
  expect(await readFile(join(project, "custom-directory", "beta", "SKILL.md"), "utf8")).toContain(
    "name: beta",
  );
  const lock = JSON.parse(await readFile(join(project, "niksi-lock.json"), "utf8"));
  expect(lock.skills.alpha).toMatchObject({
    copy: true,
    copyPath: "custom-directory",
  });
  expect(lock.skills.alpha.agents).toBeUndefined();
});

test("repeating add --copy --path restores a deleted path copy", async () => {
  const project = join(tmp, "restore-project");
  const source = join(tmp, "restore-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "alpha");
  const add = ["add", source, "alpha", "--copy", "--path", "published", "--yes"];
  expect((await runCli(project, ...add)).exitCode).toBe(0);
  const lockBefore = await readFile(join(project, "niksi-lock.json"), "utf8");
  await rm(join(project, "published", "alpha"), { recursive: true });

  const result = await runCli(project, ...add);

  expect(result.exitCode).toBe(0);
  expect(await readFile(join(project, "published", "alpha", "SKILL.md"), "utf8")).toContain(
    "name: alpha",
  );
  expect(await readFile(join(project, "niksi-lock.json"), "utf8")).toBe(lockBefore);
  const listed = await runCli(project, "list", "-p", "--json");
  expect(listed.exitCode).toBe(0);
  expect(JSON.parse(listed.stdout).skills).toMatchObject([
    { name: "alpha", state: "installed", copyPath: "published" },
  ]);
});

test("a path-copy restore keeps files that appear while it waits for confirmation", async () => {
  const project = join(tmp, "restore-race-project");
  const source = join(tmp, "restore-race-source");
  const target = join(project, "published", "alpha");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "alpha");
  const add = ["add", source, "alpha", "--copy", "--path", "published"];
  expect((await runCli(project, ...add, "--yes")).exitCode).toBe(0);
  await rm(target, { recursive: true });

  let answered = false;
  const { output } = await spawnTerminal(
    [process.execPath, cli, ...add],
    { cwd: project, env: cliEnv(tmp) },
    (sofar, terminal) => {
      if (answered || !sofar.includes("Copy 1 skill?")) return;
      answered = true;
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, "handwritten.txt"), "mine\n");
      terminal.write("\r");
    },
  );

  expect(answered).toBe(true);
  expect(output).toContain("published/alpha exists but is");
  expect(await readFile(join(target, "handwritten.txt"), "utf8")).toBe("mine\n");
});

test("a named add --copy --path ignores a changed copy of another skill", async () => {
  const project = join(tmp, "named-project");
  const source = join(tmp, "named-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "alpha");
  await makeSkill(source, "beta");
  expect(
    (await runCli(project, "add", source, "alpha", "--copy", "--path", "out", "-y")).exitCode,
  ).toBe(0);
  await rm(join(project, "out", "alpha"), { recursive: true });
  await writeFile(join(project, "out", "alpha"), "not a directory\n");
  await makeSkill(source, "alpha", "changed upstream\n");

  const result = await runCli(project, "add", source, "beta", "--copy", "--path", "out", "-y");

  expect(result.exitCode).toBe(0);
  expect(await readFile(join(project, "out", "beta", "SKILL.md"), "utf8")).toContain("name: beta");
  expect(await readFile(join(project, "out", "alpha"), "utf8")).toBe("not a directory\n");
});

test.each([false, true])(
  "an approved dependency uses the same path-copy destination root, critical: %s",
  async (critical) => {
    const project = join(tmp, `dependency-project-${critical}`);
    const sourceDir = join(tmp, `dependency-source-${critical}`);
    await mkdir(join(project, ".git"), { recursive: true });
    await makeSkill(sourceDir, "primary", "Use /helper.\n");
    await makeSkill(sourceDir, "helper");
    if (critical) await writeFile(join(sourceDir, "helper", "hooks.json"), "{}\n");

    const result = await runTerminal(
      project,
      [
        { on: "Add these dependencies?", send: " \r" },
        { on: "Copy 2 skills?", send: "\r" },
      ],
      "add",
      sourceDir,
      "primary",
      "--copy",
      "--path",
      "published",
      ...(critical ? ["--dangerous-skip-critical-approval"] : []),
    );

    expect(result.exitCode).toBe(0);
    const plan = result.stdout.slice(0, result.stdout.indexOf("Copy 2 skills?"));
    expect(plan).toContain("2 skills to published");
    expect(plan.includes("1 with critical findings: helper")).toBe(critical);
    expect(existsSync(join(project, "published", "primary", "SKILL.md"))).toBe(true);
    expect(existsSync(join(project, "published", "helper", "SKILL.md"))).toBe(true);
    const lock = JSON.parse(await readFile(join(project, "niksi-lock.json"), "utf8"));
    expect(lock.skills.primary).toMatchObject({ copy: true, copyPath: "published" });
    expect(lock.skills.helper).toMatchObject({ copy: true, copyPath: "published" });
    if (critical) {
      expect(result.stdout).toContain("critical");
      expect(result.stdout).toContain("hooks.json");
      expect(result.stdout).not.toContain("helper has 1 critical finding");
    }
  },
);

test("--path reports invalid combinations and escaping destinations as usage errors before the frame", async () => {
  const project = join(tmp, "usage-project");
  const source = join(tmp, "usage-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "demo");

  const cases = [
    { args: ["--path", "./custom-directory"], message: "Pass --copy with --path." },
    {
      args: ["--copy", "--path", "./custom-directory", "--global"],
      message: "Do not combine --path with --global.",
    },
    {
      args: ["--copy", "--path", "./custom-directory", "--agent", "claude"],
      message: "Do not combine --path with --agent.",
    },
    {
      args: ["--copy", "--path", "../outside"],
      message: "must not contain `..`",
    },
  ];
  for (const item of cases) {
    const result = await runCli(project, "add", source, "--all", "--yes", ...item.args);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(item.message);
    expect(result.stdout).toBe("");
  }
});

test("list identifies a path copy and JSON keeps source and destination paths distinct", async () => {
  const project = join(tmp, "list-project");
  const source = join(tmp, "list-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "demo");
  expect(
    (
      await runCli(
        project,
        "add",
        source,
        "demo",
        "--copy",
        "--path",
        "./custom-directory",
        "--yes",
      )
    ).exitCode,
  ).toBe(0);

  const human = await runCli(project, "list");
  expect(human.exitCode).toBe(0);
  expect(human.stdout).toContain("custom-directory/demo");
  expect(human.stdout).toContain("1 skill installed (project).");
  expect(human.stdout).not.toContain("1 missing");

  const json = await runCli(project, "list", "--json");
  expect(json.exitCode).toBe(0);
  expect(json.stderr).toBe("");
  const row = JSON.parse(json.stdout).skills[0];
  expect(row.path).toBe(`${source.slice(1)}/demo`);
  expect(row.copyPath).toBe("custom-directory");
  expect(row.state).toBe("installed");
  expect(row.agents).toEqual([]);
  expect(row.links).toEqual([]);

  await rm(join(project, "custom-directory", "demo"), { recursive: true });
  const missing = await runCli(project, "list", "--json");
  expect(missing.exitCode).toBe(0);
  expect(JSON.parse(missing.stdout).skills[0]).toMatchObject({
    copyPath: "custom-directory",
    state: "missing",
    modified: false,
  });
});

test("update detects edits and replaces the recorded path copy", async () => {
  const project = join(tmp, "update-project");
  const source = join(tmp, "update-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "demo", "version one\n");
  expect(
    (await runCli(project, "add", source, "--copy", "--path", "published", "--all", "--yes"))
      .exitCode,
  ).toBe(0);

  const installed = join(project, "published", "demo", "SKILL.md");
  await writeFile(installed, "local edit\n");
  const listed = await runCli(project, "list");
  expect(listed.stdout).toContain("1 differs from niksi-lock.json");

  await makeSkill(source, "demo", "version two\n");
  const updated = await runCli(project, "update", "demo", "--yes");
  expect(updated.exitCode).toBe(0);
  expect(updated.stdout).not.toContain("installed content is missing");
  expect(updated.stdout).toContain("published => update-source}/demo/SKILL.md");
  expect(updated.stdout).toContain("1 file changed, 5 insertions(+), 1 deletion(-)");
  expect(await readFile(installed, "utf8")).toContain("version two");
});

test("install restores a missing path copy without selecting agents", async () => {
  const project = join(tmp, "install-project");
  const source = join(tmp, "install-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "demo");
  expect(
    (await runCli(project, "add", source, "--copy", "--path", "published", "--all", "--yes"))
      .exitCode,
  ).toBe(0);

  const target = join(project, "published", "demo");
  await rm(target, { recursive: true });
  const listed = await runCli(project, "list");
  expect(listed.stdout).toMatch(/demo\s+\S+\s+published\/demo copy \(missing\)/u);
  expect(listed.stdout).toContain("1 missing");
  const installed = await runCli(project, "install", "--yes");
  expect(installed.exitCode).toBe(0);
  expect(installed.stdout).not.toContain("Linking to");
  expect(installed.stderr).not.toContain("No agent detected");
  expect(installed.stdout).toContain("1 skill in place: 1 written, 0 already present");
  expect(installed.stdout).toContain("Installed 1 skill (project).");
  expect(await readFile(join(target, "SKILL.md"), "utf8")).toContain("name: demo");
});

test("a path copy at a dangling symlink is missing, and install restores it", async () => {
  const project = join(tmp, "dangling-project");
  const source = join(tmp, "dangling-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "demo");
  expect(
    (await runCli(project, "add", source, "--copy", "--path", "published", "--all", "--yes"))
      .exitCode,
  ).toBe(0);

  const target = join(project, "published", "demo");
  const lockPath = join(project, "niksi-lock.json");
  const beforeLock = await readFile(lockPath, "utf8");
  await rm(target, { recursive: true });
  await symlink(join(tmp, "dangling-gone"), target);
  const listed = await runCli(project, "list", "--json");
  expect(listed.exitCode).toBe(0);
  expect(JSON.parse(listed.stdout).skills).toMatchObject([
    { name: "demo", state: "missing", copyPath: "published" },
  ]);

  expect((await runCli(project, "install", "--yes")).exitCode).toBe(0);
  expect((await lstat(target)).isDirectory()).toBe(true);
  expect(await readFile(join(target, "SKILL.md"), "utf8")).toContain("name: demo");
  expect(await readFile(lockPath, "utf8")).toBe(beforeLock);
  const relisted = await runCli(project, "list", "--json");
  expect(relisted.exitCode).toBe(0);
  expect(JSON.parse(relisted.stdout).skills).toMatchObject([
    { name: "demo", state: "installed", copyPath: "published" },
  ]);
});

test("install keeps a modified path copy without --yes and replaces it with --yes", async () => {
  const project = join(tmp, "modified-install-project");
  const source = join(tmp, "modified-install-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "demo");
  expect(
    (await runCli(project, "add", source, "--copy", "--path", "published", "--all", "--yes"))
      .exitCode,
  ).toBe(0);

  const file = join(project, "published", "demo", "SKILL.md");
  await writeFile(file, "keep me\n");
  const kept = await runCli(project, "install");
  expect(kept.exitCode).toBe(1);
  expect(await readFile(file, "utf8")).toBe("keep me\n");
  expect(kept.stdout).toContain("Kept your edits (1)");
  expect(kept.stderr).not.toContain("demo:");

  const restored = await runCli(project, "install", "--yes");
  expect(restored.exitCode).toBe(0);
  expect(await readFile(file, "utf8")).toContain("name: demo");
});

test("remove deletes only the managed skill directory below a destination root", async () => {
  const project = join(tmp, "remove-project");
  const source = join(tmp, "remove-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "demo");
  expect(
    (await runCli(project, "add", source, "--copy", "--path", "published", "--all", "--yes"))
      .exitCode,
  ).toBe(0);
  await writeFile(join(project, "published", "keep.txt"), "keep\n");

  const removed = await runCli(project, "remove", "demo", "--yes");
  expect(removed.exitCode).toBe(0);
  expect(existsSync(join(project, "published", "demo"))).toBe(false);
  expect(await readFile(join(project, "published", "keep.txt"), "utf8")).toBe("keep\n");
  const lock = JSON.parse(await readFile(join(project, "niksi-lock.json"), "utf8"));
  expect(lock.skills).toEqual({});
});

test.each([false, true])(
  "an unmanaged path collision skips one skill while the rest of the batch lands, critical: %s",
  async (critical) => {
    const project = join(tmp, `collision-project-${critical}`);
    const source = join(tmp, `collision-source-${critical}`);
    await mkdir(join(project, ".git"), { recursive: true });
    await makeSkill(source, "alpha");
    await makeSkill(source, "beta");
    if (critical) await writeFile(join(source, "beta", "hooks.json"), "{}\n");
    await mkdir(join(project, "published", "alpha"), { recursive: true });
    await writeFile(join(project, "published", "alpha", "mine.txt"), "mine\n");

    const result = await runCli(
      project,
      "add",
      source,
      "--copy",
      "--path",
      "published",
      "--all",
      "--yes",
      ...(critical ? ["--dangerous-skip-critical-approval"] : []),
    );
    expect(result.exitCode).toBe(1);
    if (critical) expect(result.stdout).toContain("beta: 1 critical finding, agent-config");
    expect(result.stderr).toContain("exists but is unmanaged");
    expect(result.stdout).toMatch(/Failed \(1\)\n.*alpha: .*exists but is unmanaged/u);
    expect(result.stdout.trimEnd().split("\n").at(-1)).toBe(
      "└  Added 1 of 2 skills (project). 1 failed. Commit niksi-lock.json.",
    );
    expect(await readFile(join(project, "published", "alpha", "mine.txt"), "utf8")).toBe("mine\n");
    expect(await readFile(join(project, "published", "beta", "SKILL.md"), "utf8")).toContain(
      "name: beta",
    );
    const lock = JSON.parse(await readFile(join(project, "niksi-lock.json"), "utf8"));
    expect(Object.keys(lock.skills)).toEqual(["beta"]);
  },
);

test("changing a path copy to an agent copy requires remove then add", async () => {
  const project = join(tmp, "placement-project");
  const source = join(tmp, "placement-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "demo");
  expect(
    (await runCli(project, "add", source, "--copy", "--path", "published", "--all", "--yes"))
      .exitCode,
  ).toBe(0);

  const changed = await runCli(
    project,
    "add",
    source,
    "demo",
    "--copy",
    "--agent",
    "claude",
    "--yes",
  );
  expect(changed.exitCode).toBe(1);
  expect(changed.stderr).toContain("Run `nik remove demo` first");
  const lock = JSON.parse(await readFile(join(project, "niksi-lock.json"), "utf8"));
  expect(lock.skills.demo.copyPath).toBe("published");
  expect(lock.skills.demo.agents).toBeUndefined();
});

test("install restores mixed link, agent-copy, and path-copy placements", async () => {
  const project = join(tmp, "mixed-project");
  const source = join(tmp, "mixed-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "alpha");
  await makeSkill(source, "beta");
  await makeSkill(source, "gamma");

  const additions = [
    ["alpha", "--copy", "--path", "published"],
    ["beta", "--project", "--agent", "claude"],
    ["gamma", "--project", "--copy", "--agent", "universal"],
  ];
  for (const args of additions) {
    expect((await runCli(project, "add", source, ...args, "--yes")).exitCode).toBe(0);
  }

  await rm(join(project, "published", "alpha"), { recursive: true });
  await rm(join(project, ".claude", "skills", "beta"), { force: true });
  await rm(join(project, ".niksi", "skills", "beta"), { recursive: true });
  await rm(join(project, ".agents", "skills", "gamma"), { recursive: true });

  const installed = await runCli(project, "install", "--agent", "opencode", "--yes");
  expect(installed.exitCode).toBe(0);
  expect(existsSync(join(project, "published", "alpha", "SKILL.md"))).toBe(true);
  expect((await lstat(join(project, ".claude", "skills", "beta"))).isSymbolicLink()).toBe(true);
  expect(existsSync(join(project, ".opencode", "skills", "beta"))).toBe(false);
  expect((await lstat(join(project, ".agents", "skills", "gamma"))).isDirectory()).toBe(true);
});

test("a critical finding blocks a non-interactive path copy with exit code 3", async () => {
  const project = join(tmp, "critical-project");
  const source = join(tmp, "critical-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "dangerous");
  await writeFile(
    join(source, "dangerous", "SKILL.md"),
    "---\nname: dangerous\ndescription: test\nhooks: {}\n---\n# Dangerous\n",
  );

  const result = await runCli(
    project,
    "add",
    source,
    "--copy",
    "--path",
    "published",
    "--all",
    "--yes",
  );
  expect(result.exitCode).toBe(3);
  expect(result.stdout).toContain("critical");
  expect(existsSync(join(project, "published", "dangerous"))).toBe(false);
});

test("the dangerous flag writes a path copy while retaining critical findings", async () => {
  const project = join(tmp, "skip-critical-project");
  const source = join(tmp, "skip-critical-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "dangerous");
  await writeFile(join(source, "dangerous", "hooks.json"), "{}\n");

  const result = await runCli(
    project,
    "add",
    source,
    "--copy",
    "--path",
    "published",
    "--all",
    "--yes",
    "--dangerous-skip-critical-approval",
  );

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("critical");
  expect(result.stdout).toContain("hooks.json");
  expect(result.stdout).toContain("and 1 more file (list them with --verbose)");
  expect(await readFile(join(project, "published", "dangerous", "hooks.json"), "utf8")).toBe(
    "{}\n",
  );
  const lock = JSON.parse(await readFile(join(project, "niksi-lock.json"), "utf8"));
  expect(lock.skills.dangerous).toMatchObject({ copy: true, copyPath: "published" });
  expect(JSON.stringify(lock)).not.toContain("dangerousSkipCriticalApproval");
});

test("a path-copy update needs a fresh critical approval override on each invocation", async () => {
  const project = join(tmp, "critical-update-project");
  const source = join(tmp, "critical-update-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "demo", "version one\n");
  expect(
    (await runCli(project, "add", source, "--copy", "--path", "published", "--all", "--yes"))
      .exitCode,
  ).toBe(0);
  const installed = join(project, "published", "demo", "SKILL.md");
  const lockPath = join(project, "niksi-lock.json");
  const beforeFile = await readFile(installed, "utf8");
  const beforeLock = await readFile(lockPath, "utf8");
  await makeSkill(source, "demo", "version two\n");
  await writeFile(join(source, "demo", "hooks.json"), "{}\n");

  const blocked = await runCli(project, "update", "--all", "--yes");
  expect(blocked.exitCode).toBe(3);
  expect(await readFile(installed, "utf8")).toBe(beforeFile);
  expect(await readFile(lockPath, "utf8")).toBe(beforeLock);
  expect(existsSync(join(project, "published", "demo", "hooks.json"))).toBe(false);

  const unconfirmed = await runCli(
    project,
    "update",
    "--all",
    "--dangerous-skip-critical-approval",
  );
  expect(unconfirmed.exitCode).toBe(2);
  expect(unconfirmed.stderr).toContain("Pass -y to proceed.");
  expect(await readFile(installed, "utf8")).toBe(beforeFile);
  expect(await readFile(lockPath, "utf8")).toBe(beforeLock);

  const updated = await runCli(
    project,
    "update",
    "--all",
    "--yes",
    "--dangerous-skip-critical-approval",
  );
  expect(updated.exitCode).toBe(0);
  expect(updated.stdout).toContain("critical");
  expect(updated.stdout).toContain("hooks.json");
  expect(await readFile(installed, "utf8")).toContain("version two");
  expect(await readFile(join(project, "published", "demo", "hooks.json"), "utf8")).toBe("{}\n");
  const updatedLock = await readFile(lockPath, "utf8");
  expect(JSON.parse(updatedLock).skills.demo.integrity).not.toBe(
    JSON.parse(beforeLock).skills.demo.integrity,
  );
  expect(updatedLock).not.toContain("dangerousSkipCriticalApproval");

  await makeSkill(source, "demo", "version three\n");
  await writeFile(join(source, "demo", "settings.json"), "{}\n");
  expect((await runCli(project, "update", "--all", "--yes")).exitCode).toBe(3);
  expect(await readFile(installed, "utf8")).toContain("version two");
  expect(await readFile(lockPath, "utf8")).toBe(updatedLock);
});

test("the dangerous flag does not confirm a path-copy write", async () => {
  const project = join(tmp, "unconfirmed-critical-project");
  const source = join(tmp, "unconfirmed-critical-source");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(source, "demo");
  await writeFile(join(source, "demo", "hooks.json"), "{}\n");

  const result = await runCli(
    project,
    "add",
    source,
    "--copy",
    "--path",
    "published",
    "--all",
    "--dangerous-skip-critical-approval",
  );
  expect(result.exitCode).toBe(2);
  expect(result.stdout).toContain("critical");
  expect(result.stderr).toContain("Pass -y to proceed.");
  expect(existsSync(join(project, "published", "demo"))).toBe(false);
  expect(existsSync(join(project, "niksi-lock.json"))).toBe(false);
});
