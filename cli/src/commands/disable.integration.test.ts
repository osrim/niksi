import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { $ } from "bun";
import {
  cliRunner,
  commitAll,
  initRepo,
  makeSkill,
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
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-disable-cli-test-")));
  process.env.HOME = tmp;
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  runCli = cliRunner(tmp);
  runTerminal = terminalRunner(tmp);
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const readLockJson = async (project: string): Promise<Record<string, Record<string, unknown>>> =>
  JSON.parse(await readFile(join(project, "niksi-lock.json"), "utf8")).skills;

const setup = async (name: string): Promise<{ project: string; source: string }> => {
  const project = join(tmp, `${name}-project`);
  const source = join(tmp, `${name}-source`);
  await mkdir(join(project, ".git"), { recursive: true });
  return { project, source };
};

const HID_ONE = "Hid 1 new link from Git (.git/info/exclude).";

const lastLine = (stdout: string): string => stdout.trimEnd().split("\n").at(-1) ?? "";

const addLink = async (project: string, source: string, name: string): Promise<void> => {
  const result = await runCli(project, "add", source, name, "--project", "--agent", "claude", "-y");
  expect(result.exitCode).toBe(0);
};

test("disable removes the link and canonical copy, keeps the entry, and rebuilds the exclude block", async () => {
  const project = join(tmp, "link-project");
  const source = join(tmp, "link-source");
  await mkdir(project, { recursive: true });
  expect((await Bun.$`git init -q ${project}`.quiet()).exitCode).toBe(0);
  await makeSkill(source, "alpha");
  const added = await runCli(project, "add", source, "alpha", "-p", "--agent", "claude", "-y");
  expect(added.exitCode).toBe(0);
  expect(added.stdout.split(HID_ONE).length).toBe(2);
  expect(added.stdout).not.toContain("hidden with");
  const exclude = join(project, ".git", "info", "exclude");
  expect(await readFile(exclude, "utf8")).toContain(".claude/skills/alpha");

  const disabled = await runCli(project, "disable", "alpha", "-y");
  expect(disabled.exitCode).toBe(0);
  expect(disabled.stdout).toContain("alpha: disabled");
  expect(disabled.stdout).toContain("Stopped hiding 1 removed link from Git (.git/info/exclude).");
  expect(lastLine(disabled.stdout)).toBe("└  Disabled 1 skill (project). Commit niksi-lock.json.");
  expect(existsSync(join(project, ".claude", "skills", "alpha"))).toBe(false);
  expect(existsSync(join(project, ".niksi", "skills", "alpha"))).toBe(false);
  const lock = await readLockJson(project);
  expect(lock["alpha"]).toMatchObject({
    disabled: true,
    source: "local:/",
    path: `${source.slice(1)}/alpha`,
  });
  expect(await readFile(exclude, "utf8")).not.toContain(".claude/skills/alpha");

  const enabled = await runCli(project, "enable", "alpha", "-y", "--agent", "claude");
  expect(enabled.exitCode).toBe(0);
  expect(enabled.stdout).toMatch(/alpha: enabled @ \w+/u);
  expect(enabled.stdout).toContain(HID_ONE);
  expect(lastLine(enabled.stdout)).toBe("└  Enabled 1 skill (project). Commit niksi-lock.json.");
  expect(await readFile(exclude, "utf8")).toContain(".claude/skills/alpha");
});

test("enable says it ignores --agent when every selected entry records its agents", async () => {
  const { project, source } = await setup("enable-agent-ignored");
  await makeSkill(source, "alpha");
  await addLink(project, source, "alpha");
  expect((await runCli(project, "disable", "alpha", "-y")).exitCode).toBe(0);

  const enabled = await runCli(project, "enable", "alpha", "-y", "--agent", "opencode");

  expect(enabled.exitCode).toBe(0);
  expect(enabled.stderr).toContain(
    "Ignoring --agent. Every skill to restore records its destination.",
  );
  expect(existsSync(join(project, ".claude", "skills", "alpha"))).toBe(true);
  expect(existsSync(join(project, ".opencode", "skills", "alpha"))).toBe(false);
  const alpha = (await readLockJson(project))["alpha"]!;
  expect(alpha["agents"]).toEqual(["claude"]);
  expect(alpha["disabled"]).toBeUndefined();
  const listed = await runCli(project, "list", "--json");
  expect(listed.exitCode).toBe(0);
  expect(JSON.parse(listed.stdout).skills).toMatchObject([
    { name: "alpha", state: "installed", agents: ["claude"] },
  ]);
});

test("disable with a local source path disables every entry from that source only", async () => {
  const { project, source } = await setup("by-source");
  const other = join(tmp, "by-source-other");
  await makeSkill(source, "alpha");
  await makeSkill(source, "beta");
  await makeSkill(other, "gamma");
  await addLink(project, source, "alpha");
  await addLink(project, source, "beta");
  await addLink(project, other, "gamma");

  const result = await runCli(project, "disable", source, "-y");
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("alpha: disabled");
  expect(result.stdout).toContain("beta: disabled");
  const lock = await readLockJson(project);
  expect(lock["alpha"]!["disabled"]).toBe(true);
  expect(lock["beta"]!["disabled"]).toBe(true);
  expect(lock["gamma"]!["disabled"]).toBeUndefined();
  expect((await lstat(join(project, ".claude", "skills", "gamma"))).isSymbolicLink()).toBe(true);

  const enabled = await runCli(project, "enable", source, "-y", "--agent", "claude");
  expect(enabled.exitCode).toBe(0);
  expect(enabled.stdout).toContain("alpha: enabled");
  expect(enabled.stdout).toContain("beta: enabled");
  expect((await readLockJson(project))["alpha"]!["disabled"]).toBeUndefined();
});

test("list shows a disabled skill as disabled, not missing, and --json carries the flag", async () => {
  const { project, source } = await setup("list");
  await makeSkill(source, "alpha");
  await makeSkill(source, "beta");
  await addLink(project, source, "alpha");
  await addLink(project, source, "beta");
  expect((await runCli(project, "disable", "alpha", "-y")).exitCode).toBe(0);

  const human = await runCli(project, "list");
  expect(human.exitCode).toBe(0);
  expect(human.stdout).toMatch(/alpha\s+\S+\s+disabled/u);
  expect(human.stdout).toContain("2 skills recorded (project); 1 disabled.");
  expect(human.stdout).not.toContain("missing");

  const json = await runCli(project, "list", "--json");
  expect(json.exitCode).toBe(0);
  const rows = JSON.parse(json.stdout).skills;
  const alpha = rows.find((row: { name: string }) => row.name === "alpha");
  expect(alpha.disabled).toBe(true);
  expect(alpha.state).toBe("disabled");
  expect(alpha.agents).toEqual([]);
  expect(alpha.links).toEqual([]);
  const beta = rows.find((row: { name: string }) => row.name === "beta");
  expect(beta.disabled).toBeUndefined();
  expect(beta.state).toBe("installed");
});

test("install restores enabled entries only and reports the disabled ones", async () => {
  const { project, source } = await setup("install");
  await makeSkill(source, "alpha");
  await makeSkill(source, "delta");
  await addLink(project, source, "alpha");
  expect(
    (await runCli(project, "add", source, "delta", "--copy", "--path", "published", "-y")).exitCode,
  ).toBe(0);
  expect((await runCli(project, "disable", "alpha", "-y")).exitCode).toBe(0);
  await rm(join(project, "published", "delta"), { recursive: true });

  const installed = await runCli(project, "install", "-y");
  expect(installed.exitCode).toBe(0);
  expect(installed.stdout).toContain("1 disabled: alpha");
  expect(installed.stdout).toContain("nik enable");
  expect(installed.stdout).not.toContain("Linking to");
  expect(installed.stdout).toContain("Installed 1 skill (project).");
  expect(existsSync(join(project, "published", "delta", "SKILL.md"))).toBe(true);
  expect(existsSync(join(project, ".claude", "skills", "alpha"))).toBe(false);
  expect(existsSync(join(project, ".niksi", "skills", "alpha"))).toBe(false);
});

test("update skips a disabled skill and refuses to check it by name", async () => {
  const { project, source } = await setup("update");
  await makeSkill(source, "alpha", "version one\n");
  await makeSkill(source, "beta", "version one\n");
  await addLink(project, source, "alpha");
  await addLink(project, source, "beta");
  expect((await runCli(project, "disable", "alpha", "-y")).exitCode).toBe(0);
  const before = await readFile(join(project, "niksi-lock.json"), "utf8");
  await makeSkill(source, "alpha", "version two\n");
  await makeSkill(source, "beta", "version two\n");

  const all = await runCli(project, "update", "--all", "-y");
  expect(all.exitCode).toBe(0);
  expect(all.stdout).toContain("1 disabled: alpha");
  expect(all.stdout).toContain("Updated: beta\n");
  expect(existsSync(join(project, ".niksi", "skills", "alpha"))).toBe(false);
  const after = await readLockJson(project);
  expect(after["alpha"]).toEqual(JSON.parse(before).skills.alpha);
  expect(after["beta"]!["integrity"]).not.toBe(JSON.parse(before).skills.beta.integrity);

  const named = await runCli(project, "update", "alpha", "-y");
  expect(named.exitCode).toBe(1);
  expect(named.stderr).toContain("alpha: disabled");
  expect(named.stderr).toContain("nik enable alpha");
});

test("enable restores a reviewed skill without a file list, findings, or review", async () => {
  const { project, source } = await setup("enable-critical");
  await makeSkill(source, "risky");
  await writeFile(join(source, "risky", "hooks.json"), "{}\n");
  const added = await runCli(
    project,
    "add",
    source,
    "risky",
    "--project",
    "--agent",
    "claude",
    "-y",
    "--dangerous-skip-critical-approval",
  );
  expect(added.exitCode).toBe(0);
  expect(added.stdout).toContain("critical");
  expect((await runCli(project, "disable", "risky", "-y")).exitCode).toBe(0);

  const enabled = await runCli(project, "enable", "risky", "-y", "--agent", "claude");
  expect(enabled.exitCode).toBe(0);
  expect(enabled.stdout).toContain("risky: enabled");
  expect(enabled.stdout).not.toContain("critical");
  expect(enabled.stdout).not.toContain("hooks.json");
  expect(enabled.stdout).not.toMatch(/: \d+ files?\b/u);
  expect(enabled.stdout).not.toContain("Review files");
  expect((await lstat(join(project, ".claude", "skills", "risky"))).isSymbolicLink()).toBe(true);
  expect(await readFile(join(project, ".niksi", "skills", "risky", "hooks.json"), "utf8")).toBe(
    "{}\n",
  );
  expect((await readLockJson(project))["risky"]!["disabled"]).toBeUndefined();
});

test("enable keeps a skill disabled and exits 1 when its local source changed", async () => {
  const { project, source } = await setup("enable-changed");
  await makeSkill(source, "alpha");
  await addLink(project, source, "alpha");
  expect((await runCli(project, "disable", "alpha", "-y")).exitCode).toBe(0);
  await makeSkill(source, "alpha", "edited\n");

  const enabled = await runCli(project, "enable", "alpha", "-y", "--agent", "claude");

  expect(enabled.exitCode).toBe(1);
  expect(existsSync(join(project, ".claude", "skills", "alpha"))).toBe(false);
  expect(existsSync(join(project, ".niksi", "skills", "alpha"))).toBe(false);
  expect((await readLockJson(project))["alpha"]!["disabled"]).toBe(true);
});

test("disable and enable on the wrong state report it and exit 0", async () => {
  const { project, source } = await setup("already");
  await makeSkill(source, "alpha");
  await addLink(project, source, "alpha");

  const enabled = await runCli(project, "enable", "alpha", "-y");
  expect(enabled.exitCode).toBe(0);
  expect(enabled.stdout).toContain("alpha: already enabled");
  expect(enabled.stdout).toContain("Nothing to enable.");

  expect((await runCli(project, "disable", "alpha", "-y")).exitCode).toBe(0);
  const disabled = await runCli(project, "disable", "alpha", "-y");
  expect(disabled.exitCode).toBe(0);
  expect(disabled.stdout).toContain("alpha: already disabled");
  expect(disabled.stdout).toContain("Nothing to disable.");
});

test("disable without names or a terminal, or with a skill coordinate, exits 2", async () => {
  const { project, source } = await setup("usage");
  await makeSkill(source, "alpha");
  await addLink(project, source, "alpha");

  const picker = await runCli(project, "disable");
  expect(picker.exitCode).toBe(2);
  expect(picker.stderr).toContain("Pass skill names or --all.");

  const coordinate = await runCli(project, "disable", "owner/repo/alpha", "-y");
  expect(coordinate.exitCode).toBe(2);
  expect(coordinate.stderr).toContain("owner/repo/alpha");

  const unknown = await runCli(project, "disable", "owner/repo", "-y");
  expect(unknown.exitCode).toBe(1);
  expect(unknown.stderr).toContain("Not recorded: owner/repo");
  expect((await readLockJson(project))["alpha"]!["disabled"]).toBeUndefined();
});

test("disable warns that a modified skill's edits are discarded", async () => {
  const { project, source } = await setup("modified");
  await makeSkill(source, "alpha");
  await addLink(project, source, "alpha");
  await writeFile(join(project, ".niksi", "skills", "alpha", "SKILL.md"), "local edit\n");

  const disabled = await runCli(project, "disable", "alpha", "-y");
  expect(disabled.exitCode).toBe(0);
  expect(disabled.stderr).toContain("1 skill modified since install: alpha");
  expect(disabled.stderr).toContain("Disabling discards those edits");
  expect(existsSync(join(project, ".niksi", "skills", "alpha"))).toBe(false);
});

test("add holds a disabled skill and names nik enable", async () => {
  const { project, source } = await setup("add-held");
  await makeSkill(source, "alpha");
  await addLink(project, source, "alpha");
  expect((await runCli(project, "disable", "alpha", "-y")).exitCode).toBe(0);

  const added = await runCli(
    project,
    "add",
    source,
    "alpha",
    "--project",
    "--agent",
    "claude",
    "-y",
  );
  expect(added.exitCode).toBe(1);
  expect(added.stderr).toContain("alpha is already disabled");
  expect(added.stderr).toContain("nik enable alpha");
  expect(added.stdout).not.toContain("Review files");
  expect(Object.keys(await readLockJson(project))).toEqual(["alpha"]);
});

test("remove deletes a disabled entry without an exclude line, since the block did not change", async () => {
  const { project, source } = await setup("remove");
  expect((await Bun.$`git init -q ${project}`.quiet()).exitCode).toBe(0);
  await makeSkill(source, "alpha");
  await addLink(project, source, "alpha");
  expect((await runCli(project, "disable", "alpha", "-y")).exitCode).toBe(0);

  const removed = await runCli(project, "remove", "alpha", "-y");
  expect(removed.exitCode).toBe(0);
  expect(removed.stdout).toContain("alpha: removed from niksi-lock.json");
  expect(removed.stdout).not.toContain(".git/info/exclude");
  expect(lastLine(removed.stdout)).toBe("└  Removed 1 skill (project). Commit niksi-lock.json.");
  expect(await readLockJson(project)).toEqual({});
});

test("agent copies and path copies go through a disable and enable cycle", async () => {
  const { project, source } = await setup("copies");
  await makeSkill(source, "gamma");
  await makeSkill(source, "delta");
  expect(
    (
      await runCli(
        project,
        "add",
        source,
        "gamma",
        "--project",
        "--copy",
        "--agent",
        "universal",
        "-y",
      )
    ).exitCode,
  ).toBe(0);
  expect(
    (await runCli(project, "add", source, "delta", "--copy", "--path", "published", "-y")).exitCode,
  ).toBe(0);

  const disabled = await runCli(project, "disable", "--all", "-y");
  expect(disabled.exitCode).toBe(0);
  expect(existsSync(join(project, ".agents", "skills", "gamma"))).toBe(false);
  expect(existsSync(join(project, "published", "delta"))).toBe(false);
  let lock = await readLockJson(project);
  expect(lock["gamma"]).toMatchObject({ copy: true, agents: ["universal"], disabled: true });
  expect(lock["delta"]).toMatchObject({ copy: true, copyPath: "published", disabled: true });

  const enabled = await runCli(project, "enable", "--all", "-y");
  expect(enabled.exitCode).toBe(0);
  expect(enabled.stdout).not.toContain("Linking to");
  expect(enabled.stderr).not.toContain("No agent detected");
  expect((await lstat(join(project, ".agents", "skills", "gamma"))).isDirectory()).toBe(true);
  expect(existsSync(join(project, "published", "delta", "SKILL.md"))).toBe(true);
  lock = await readLockJson(project);
  expect(lock["gamma"]!["disabled"]).toBeUndefined();
  expect(lock["delta"]!["disabled"]).toBeUndefined();
});

test("a disabled skill's old path belongs to whatever replaced it: list, enable, and remove leave it alone", async () => {
  const { project, source } = await setup("released");
  await makeSkill(source, "gamma");
  await makeSkill(source, "delta");
  const added = [
    await runCli(
      project,
      "add",
      source,
      "gamma",
      "--project",
      "--copy",
      "--agent",
      "universal",
      "-y",
    ),
    await runCli(project, "add", source, "delta", "--copy", "--path", "published", "-y"),
  ];
  expect(added.map((result) => result.exitCode)).toEqual([0, 0]);
  expect((await runCli(project, "disable", "--all", "-y")).exitCode).toBe(0);
  const replacements = [
    join(project, ".agents", "skills", "gamma"),
    join(project, "published", "delta"),
  ];
  for (const dir of replacements) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), "someone else's skill\n");
  }

  const listed = await runCli(project, "list", "--json");
  expect(listed.exitCode).toBe(0);
  const rows = JSON.parse(listed.stdout).skills as Record<string, unknown>[];
  expect(rows.map(({ name, state, modified }) => ({ name, state, modified }))).toEqual([
    { name: "delta", state: "disabled", modified: false },
    { name: "gamma", state: "disabled", modified: false },
  ]);

  const enabled = await runCli(project, "enable", "--all", "-y");
  expect(enabled.exitCode).toBe(1);
  const lock = await readLockJson(project);
  expect(lock["gamma"]!["disabled"]).toBe(true);
  expect(lock["delta"]!["disabled"]).toBe(true);

  const removed = await runCli(project, "remove", "--all", "-y");
  expect(removed.exitCode).toBe(0);
  expect(removed.stdout).not.toContain("modified");
  expect(removed.stdout).toContain("delta: removed from niksi-lock.json");
  expect(removed.stdout).toContain("gamma: removed from niksi-lock.json");
  expect(await readLockJson(project)).toEqual({});
  for (const dir of replacements) {
    expect(await readFile(join(dir, "SKILL.md"), "utf8")).toBe("someone else's skill\n");
  }
});

test("enable refuses whatever took a disabled skill's old canonical or agent path, including a link into the canonical tree", async () => {
  const { project, source } = await setup("released-links");
  await rm(join(project, ".git"), { recursive: true });
  await initRepo(project);
  for (const name of ["alpha", "beta", "gamma"]) await makeSkill(source, name);
  await addLink(project, source, "alpha");
  await addLink(project, source, "beta");
  const copied = await runCli(
    project,
    "add",
    source,
    "gamma",
    "-p",
    "--copy",
    "--agent",
    "universal",
    "-y",
  );
  expect(copied.exitCode).toBe(0);
  expect((await runCli(project, "disable", "--all", "-y")).exitCode).toBe(0);
  const other = join(project, ".niksi", "skills", "other");
  await mkdir(join(project, ".niksi", "skills", "alpha"), { recursive: true });
  await writeFile(join(project, ".niksi", "skills", "alpha", "SKILL.md"), "someone else's skill\n");
  await mkdir(other, { recursive: true });
  await writeFile(join(other, "SKILL.md"), "another skill\n");
  await symlink("../../.niksi/skills/other", join(project, ".claude", "skills", "beta"));
  await mkdir(join(project, ".agents", "skills"), { recursive: true });
  await symlink("../../.niksi/skills/other", join(project, ".agents", "skills", "gamma"));

  const enabled = await runCli(project, "enable", "--all", "-y");

  expect(enabled.exitCode).toBe(1);
  const lock = await readLockJson(project);
  expect(["alpha", "beta", "gamma"].map((name) => lock[name]!["disabled"])).toEqual([
    true,
    true,
    true,
  ]);
  const listed = await runCli(project, "list", "--json");
  expect(listed.exitCode).toBe(0);
  const rows = JSON.parse(listed.stdout).skills as Record<string, unknown>[];
  expect(rows.map(({ name, state }) => ({ name, state }))).toEqual([
    { name: "alpha", state: "disabled" },
    { name: "beta", state: "disabled" },
    { name: "gamma", state: "disabled" },
  ]);
  for (const path of [".claude/skills/beta", ".agents/skills/gamma"]) {
    expect((await $`git -C ${project} check-ignore -q ${path}`.nothrow().quiet()).exitCode).toBe(1);
  }
  expect(await readFile(join(project, ".niksi", "skills", "alpha", "SKILL.md"), "utf8")).toBe(
    "someone else's skill\n",
  );
  expect(await readFile(join(other, "SKILL.md"), "utf8")).toBe("another skill\n");
  for (const link of [
    join(project, ".claude", "skills", "beta"),
    join(project, ".agents", "skills", "gamma"),
  ]) {
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
  }
});

// Root writes into a read-only directory, so the write this test needs to fail succeeds.
test.skipIf(process.getuid?.() === 0)(
  "an enable that fails partway removes what it wrote, so a retry can restore the skill",
  async () => {
    const { project, source } = await setup("partial-enable");
    await makeSkill(source, "gamma");
    const added = await runCli(
      project,
      "add",
      source,
      "gamma",
      "-p",
      "--copy",
      "--agent",
      "universal",
      "-y",
    );
    expect(added.exitCode).toBe(0);
    expect((await runCli(project, "disable", "gamma", "-y")).exitCode).toBe(0);
    const lockfile = join(project, "niksi-lock.json");
    const written = JSON.parse(await readFile(lockfile, "utf8"));
    written.skills.gamma.agents = ["universal", "claude"];
    await writeFile(lockfile, JSON.stringify(written));
    const blocked = join(project, ".claude", "skills");
    await mkdir(blocked, { recursive: true });
    await chmod(blocked, 0o555);

    const failed = await runCli(project, "enable", "gamma", "-y");
    await chmod(blocked, 0o755);

    expect(failed.exitCode).toBe(1);
    expect(existsSync(join(project, ".agents", "skills", "gamma"))).toBe(false);
    expect((await readLockJson(project))["gamma"]!["disabled"]).toBe(true);
    const retried = await runCli(project, "enable", "gamma", "-y");
    expect(retried.exitCode).toBe(0);
    for (const dir of [".agents", ".claude"]) {
      expect(existsSync(join(project, dir, "skills", "gamma", "SKILL.md"))).toBe(true);
    }
  },
);

test("disabling an adopted copy whose real directory is gone deletes its dangling link", async () => {
  const { project, source } = await setup("dangling-copy");
  await makeSkill(source, "pdf");
  await makeSkill(join(project, ".agents", "skills"), "pdf");
  await mkdir(join(project, ".claude", "skills"), { recursive: true });
  await symlink("../../.agents/skills/pdf", join(project, ".claude", "skills", "pdf"));
  expect((await runCli(project, "adopt", "pdf", "-p", "-y", "--source", source)).exitCode).toBe(0);
  await rename(join(project, ".agents", "skills", "pdf"), join(tmp, "dangling-copy-moved"));

  const disabled = await runCli(project, "disable", "pdf", "-y");
  expect(disabled.exitCode).toBe(0);
  expect(disabled.stdout).toContain("pdf: disabled");
  expect(await lstat(join(project, ".claude", "skills", "pdf")).catch(() => null)).toBeNull();
  expect((await readLockJson(project))["pdf"]).toMatchObject({
    copy: true,
    agents: ["universal", "claude"],
    disabled: true,
  });
  const listed = await runCli(project, "list", "--json");
  expect(listed.exitCode).toBe(0);
  expect(JSON.parse(listed.stdout).skills).toMatchObject([{ name: "pdf", state: "disabled" }]);
});

const setupReferenced = async (name: string): Promise<{ project: string; source: string }> => {
  const { project, source } = await setup(name);
  await makeSkill(source, "grilling");
  await makeSkill(source, "wayfinder", "Hand off to /grilling.\n");
  await makeSkill(source, "implement", "Run the `grilling` skill first.\n");
  return { project, source };
};

test("disable names the enabled skills that reference it before the confirm prompt", async () => {
  const { project, source } = await setupReferenced("referenced-confirm");
  for (const name of ["grilling", "wayfinder", "implement"]) await addLink(project, source, name);

  const declined = await runTerminal(
    project,
    [{ on: "Disable grilling (project)?", send: "n\r" }],
    "disable",
    "grilling",
  );

  expect(declined.exitCode).toBe(0);
  const warning = declined.stdout.indexOf("grilling is referenced by implement, wayfinder");
  expect(warning).toBeGreaterThan(-1);
  expect(warning).toBeLessThan(declined.stdout.indexOf("Disable grilling (project)?"));
  expect((await readLockJson(project))["grilling"]!["disabled"]).toBeUndefined();
});

test("disable -y warns and proceeds, and a disabled referrer does not count", async () => {
  const { project, source } = await setupReferenced("referenced-yes");
  for (const name of ["grilling", "wayfinder", "implement"]) await addLink(project, source, name);
  expect((await runCli(project, "disable", "implement", "-y")).exitCode).toBe(0);

  const disabled = await runCli(project, "disable", "grilling", "-y");

  expect(disabled.exitCode).toBe(0);
  expect(disabled.stderr).toContain("grilling is referenced by wayfinder\n");
  expect(disabled.stdout).toContain("grilling: disabled");
  expect(existsSync(join(project, ".claude", "skills", "grilling"))).toBe(false);
  expect((await readLockJson(project))["grilling"]!["disabled"]).toBe(true);
});

test("disabling a skill together with its referrers warns about neither", async () => {
  const { project, source } = await setupReferenced("referenced-batch");
  await makeSkill(source, "grilling", "Back to /wayfinder.\n");
  await addLink(project, source, "grilling");
  await addLink(project, source, "wayfinder");

  const disabled = await runCli(project, "disable", "grilling", "wayfinder", "-y");

  expect(disabled.exitCode).toBe(0);
  expect(disabled.stderr).not.toContain("is referenced by");
  const lock = await readLockJson(project);
  expect(lock["grilling"]!["disabled"]).toBe(true);
  expect(lock["wayfinder"]!["disabled"]).toBe(true);
});

test("disable catches a referrer installed from another source", async () => {
  const { project, source } = await setupReferenced("referenced-cross");
  const other = join(tmp, "referenced-cross-other");
  await makeSkill(other, "planner", "Then use /grilling.\n");
  await addLink(project, source, "grilling");
  await addLink(project, other, "planner");

  const disabled = await runCli(project, "disable", "grilling", "-y");

  expect(disabled.exitCode).toBe(0);
  expect(disabled.stderr).toContain("grilling is referenced by planner");
  expect((await readLockJson(project))["grilling"]!["disabled"]).toBe(true);
});

test("a link keeps its agents through disable, and enable records agents for an entry without them", async () => {
  const { project, source } = await setup("link-agents");
  await makeSkill(source, "alpha");
  await makeSkill(source, "beta");
  await addLink(project, source, "alpha");
  await addLink(project, source, "beta");
  expect((await runCli(project, "disable", "alpha", "beta", "-y")).exitCode).toBe(0);
  const lockfile = join(project, "niksi-lock.json");
  const written = JSON.parse(await readFile(lockfile, "utf8"));
  expect(written.skills.alpha.agents).toEqual(["claude"]);
  delete written.skills.beta.agents;
  await writeFile(lockfile, JSON.stringify(written));

  const enabled = await runCli(project, "enable", "--all", "-y", "--agent", "opencode");

  expect(enabled.exitCode).toBe(0);
  expect((await lstat(join(project, ".claude", "skills", "alpha"))).isSymbolicLink()).toBe(true);
  expect(existsSync(join(project, ".opencode", "skills", "alpha"))).toBe(false);
  expect((await lstat(join(project, ".opencode", "skills", "beta"))).isSymbolicLink()).toBe(true);
  const lock = await readLockJson(project);
  expect(lock["alpha"]!["agents"]).toEqual(["claude"]);
  expect(lock["beta"]!["agents"]).toEqual(["opencode"]);
  expect(lock["beta"]!["disabled"]).toBeUndefined();
});

test("disable records the agent of a dangling link for an entry without agents", async () => {
  const { project, source } = await setup("dangling-link-agents");
  await makeSkill(source, "alpha");
  await addLink(project, source, "alpha");
  const lockfile = join(project, "niksi-lock.json");
  const written = JSON.parse(await readFile(lockfile, "utf8"));
  delete written.skills.alpha.agents;
  await writeFile(lockfile, JSON.stringify(written));
  await rm(join(project, ".niksi", "skills", "alpha"), { recursive: true });

  expect((await runCli(project, "disable", "alpha", "-y")).exitCode).toBe(0);

  expect(await lstat(join(project, ".claude", "skills", "alpha")).catch(() => null)).toBeNull();
  expect((await readLockJson(project))["alpha"]).toMatchObject({
    agents: ["claude"],
    disabled: true,
  });
});

test("enable restores nothing from a source that niksi.json does not allow", async () => {
  const { project, source } = await setup("policy-enable");
  await makeSkill(source, "alpha");
  await initRepo(source);
  await commitAll(source, "first");
  const url = pathToFileURL(source).href;
  await addLink(project, url, "alpha");
  expect((await runCli(project, "disable", "alpha", "-y")).exitCode).toBe(0);
  await writeFile(join(project, "niksi.json"), '{"policy":{"sources":{}}}\n');

  const listedAlpha = async (): Promise<Record<string, unknown>> => {
    const listed = await runCli(project, "list", "--json");
    expect(listed.exitCode).toBe(0);
    return JSON.parse(listed.stdout).skills.find((row: { name: string }) => row.name === "alpha");
  };

  const refused = await runCli(project, "enable", "alpha", "-y");
  expect(refused.exitCode).toBe(1);
  expect(existsSync(join(project, ".claude", "skills", "alpha"))).toBe(false);
  expect(existsSync(join(project, ".niksi", "skills", "alpha"))).toBe(false);
  expect((await readLockJson(project))["alpha"]).toMatchObject({ disabled: true });
  expect(await listedAlpha()).toMatchObject({ disabled: true, links: [] });

  await writeFile(
    join(project, "niksi.json"),
    JSON.stringify({ policy: { sources: { git: [url] } } }),
  );
  const allowed = await runCli(project, "enable", "alpha", "-y");
  expect(allowed.exitCode).toBe(0);
  expect((await lstat(join(project, ".claude", "skills", "alpha"))).isSymbolicLink()).toBe(true);
  expect(await readFile(join(project, ".niksi", "skills", "alpha", "SKILL.md"), "utf8")).toContain(
    "name: alpha",
  );
  const lock = (await readLockJson(project))["alpha"]!;
  expect(lock["disabled"]).toBeUndefined();
  expect(lock["agents"]).toEqual(["claude"]);
  const row = await listedAlpha();
  expect(row["disabled"]).toBeUndefined();
  expect(row).toMatchObject({
    agents: ["claude"],
    links: [join(project, ".claude", "skills", "alpha")],
  });
});

test("disable refuses to delete the only copy, and disables the rest of the batch", async () => {
  const { project, source } = await setup("only-copy");
  await makeSkill(source, "alpha");
  await makeSkill(`${source}-gone`, "bravo");
  await makeSkill(join(project, ".claude", "skills"), "notes");
  expect((await runCli(project, "adopt", "--all", "-p", "-y")).exitCode).toBe(0);
  await addLink(project, source, "alpha");
  await addLink(project, `${source}-gone`, "bravo");
  await rm(`${source}-gone`, { recursive: true });
  await writeFile(join(project, ".claude", "skills", "notes", "todo.txt"), "edited since\n");

  const result = await runCli(project, "disable", "--all", "-y");

  expect(result.exitCode).toBe(1);
  expect(result.stderr).not.toContain("Disabling discards those edits");
  expect(existsSync(join(project, ".claude", "skills", "notes", "todo.txt"))).toBe(true);
  expect(existsSync(join(project, ".claude", "skills", "bravo", "SKILL.md"))).toBe(true);
  expect(existsSync(join(project, ".claude", "skills", "alpha"))).toBe(false);
  const lock = await readLockJson(project);
  expect(Object.keys(lock).toSorted()).toEqual(["alpha", "bravo", "notes"]);
  expect(Object.keys(lock).filter((name) => lock[name]!.disabled === true)).toEqual(["alpha"]);
  const listed = JSON.parse((await runCli(project, "list", "--json")).stdout).skills;
  expect(listed).toMatchObject([
    { name: "alpha", state: "disabled" },
    { name: "bravo", state: "installed" },
    { name: "notes", state: "modified" },
  ]);
});
