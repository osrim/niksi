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
import {
  cliRunner,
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
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-remove-cli-test-")));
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
  await makeSkill(source, "grilling");
  await makeSkill(source, "wayfinder", "Hand off to /grilling.\n");
  await makeSkill(source, "implement", "Run the `grilling` skill first.\n");
  return { project, source };
};

const addLink = async (project: string, source: string, name: string): Promise<void> => {
  const result = await runCli(project, "add", source, name, "--project", "--agent", "claude", "-y");
  expect(result.exitCode).toBe(0);
};

test("remove names the skills that reference it before the confirm prompt", async () => {
  const { project, source } = await setup("before-confirm");
  for (const name of ["grilling", "wayfinder", "implement"]) await addLink(project, source, name);

  const declined = await runTerminal(
    project,
    [{ on: "Remove grilling (project)?", send: "n\r" }],
    "remove",
    "grilling",
  );

  expect(declined.exitCode).toBe(0);
  const warning = declined.stdout.indexOf("grilling is referenced by implement, wayfinder");
  expect(warning).toBeGreaterThan(-1);
  expect(warning).toBeLessThan(declined.stdout.indexOf("Remove grilling (project)?"));
  expect(Object.keys(await readLockJson(project)).toSorted()).toEqual([
    "grilling",
    "implement",
    "wayfinder",
  ]);
});

test("answering No after picking two skills ends with Nothing removed., and an empty picker with Nothing selected.", async () => {
  const { project, source } = await setup("confirm-no");
  for (const name of ["grilling", "wayfinder", "implement"]) await addLink(project, source, name);

  const declined = await runTerminal(
    project,
    [
      { on: "Select skills to remove", send: " \u001b[B \r" },
      { on: "(project)?", send: "n\r" },
    ],
    "remove",
  );

  expect(declined.exitCode).toBe(0);
  expect(declined.stdout.trimEnd().split("\n").at(-1)).toContain("Nothing removed.");
  expect(Object.keys(await readLockJson(project))).toHaveLength(3);

  const empty = await runTerminal(
    project,
    [{ on: "Select skills to remove", send: "\r" }],
    "remove",
  );

  expect(empty.exitCode).toBe(0);
  expect(empty.stdout.trimEnd().split("\n").at(-1)).toContain("Nothing selected.");
});

test("remove -y warns and proceeds", async () => {
  const { project, source } = await setup("yes");
  await addLink(project, source, "grilling");
  await addLink(project, source, "wayfinder");

  const removed = await runCli(project, "remove", "grilling", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stderr).toContain("grilling is referenced by wayfinder");
  expect(removed.stdout).toContain("grilling: removed");
  expect(existsSync(join(project, ".claude", "skills", "grilling"))).toBe(false);
  expect(Object.keys(await readLockJson(project))).toEqual(["wayfinder"]);
  const listed = await runCli(project, "list", "--json");
  expect(listed.exitCode).toBe(0);
  expect(JSON.parse(listed.stdout).skills.map((row: { name: string }) => row.name)).toEqual([
    "wayfinder",
  ]);
});

test("remove stays quiet when nothing references the skill", async () => {
  const { project, source } = await setup("quiet");
  await addLink(project, source, "grilling");
  await addLink(project, source, "wayfinder");

  const removed = await runCli(project, "remove", "wayfinder", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stderr).not.toContain("is referenced by");
  expect(removed.stderr).not.toContain("modified since install");
  expect(Object.keys(await readLockJson(project))).toEqual(["grilling"]);
});

const MODIFIED_WARNING = "1 skill modified since install: grilling";
const DISCARDS = "Removing discards those edits and cannot be undone.";

const addModified = async (name: string): Promise<string> => {
  const { project, source } = await setup(name);
  await addLink(project, source, "grilling");
  await writeFile(join(project, ".niksi", "skills", "grilling", "SKILL.md"), "local edit\n");
  return project;
};

test("remove warns that a modified skill's edits are discarded before the confirm prompt", async () => {
  const project = await addModified("modified-confirm");

  const declined = await runTerminal(
    project,
    [{ on: "Remove grilling (project)?", send: "n\r" }],
    "remove",
    "grilling",
  );

  expect(declined.exitCode).toBe(0);
  const warning = declined.stdout.indexOf(MODIFIED_WARNING);
  expect(warning).toBeGreaterThan(-1);
  expect(declined.stdout).toContain(DISCARDS);
  expect(warning).toBeLessThan(declined.stdout.indexOf("Remove grilling (project)?"));
  expect(Object.keys(await readLockJson(project))).toEqual(["grilling"]);
});

test("remove -y without a terminal warns about a modified skill and removes it", async () => {
  const project = await addModified("modified-yes");

  const removed = await runCli(project, "remove", "grilling", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stderr).toContain(MODIFIED_WARNING);
  expect(removed.stderr).toContain(DISCARDS);
  expect(existsSync(join(project, ".niksi", "skills", "grilling"))).toBe(false);
  expect(await readLockJson(project)).toEqual({});
});

test("remove counts a disabled referrer", async () => {
  const { project, source } = await setup("disabled-referrer");
  await addLink(project, source, "grilling");
  await addLink(project, source, "wayfinder");
  expect((await runCli(project, "disable", "wayfinder", "-y")).exitCode).toBe(0);

  const removed = await runCli(project, "remove", "grilling", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stderr).toContain("grilling is referenced by wayfinder");
  expect(await readLockJson(project)).toEqual({
    wayfinder: expect.objectContaining({ disabled: true }),
  });
});

test("removing a skill together with its referrers warns about neither", async () => {
  const { project, source } = await setup("batch");
  await makeSkill(source, "grilling", "Back to /wayfinder.\n");
  for (const name of ["grilling", "wayfinder", "implement"]) await addLink(project, source, name);

  const removed = await runCli(project, "remove", "grilling", "wayfinder", "implement", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stderr).not.toContain("is referenced by");
  expect(await readLockJson(project)).toEqual({});
});

test("remove catches a referrer installed from another source", async () => {
  const { project, source } = await setup("cross-source");
  const other = join(tmp, "cross-source-other");
  await makeSkill(other, "planner", "Then use /grilling.\n");
  await addLink(project, source, "grilling");
  await addLink(project, other, "planner");

  const removed = await runCli(project, "remove", "grilling", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stderr).toContain("grilling is referenced by planner");
  expect(Object.keys(await readLockJson(project))).toEqual(["planner"]);
});

test("remove counts a repeated name once", async () => {
  const { project, source } = await setup("duplicate-names");
  await addLink(project, source, "grilling");

  const removed = await runCli(project, "remove", "grilling", "grilling", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stdout.match(/grilling: removed/gu)).toHaveLength(1);
  expect(removed.stdout).toContain("Removed 1 skill (project).");
  expect(await readLockJson(project)).toEqual({});
  expect(existsSync(join(project, ".claude", "skills", "grilling"))).toBe(false);
});

const NOTES = join(".claude", "skills", "my-notes");

const readNotes = (project: string, dir = NOTES): Promise<string> =>
  readFile(join(project, dir, "SKILL.md"), "utf8");

const adoptAll = async (project: string): Promise<void> => {
  const adopted = await runCli(project, "adopt", "--all", "-p", "-y");
  expect(adopted.exitCode).toBe(0);
};

// `my-notes` is its own source, as `nik adopt` records a skill with no known source.
const ownSource = async (name: string): Promise<{ project: string; source: string }> => {
  const made = await setup(name);
  await makeSkill(join(made.project, ".claude", "skills"), "my-notes");
  await writeFile(join(made.project, NOTES, "todo.txt"), "only here\n");
  await adoptAll(made.project);
  return made;
};

test("remove -y stops tracking a skill that is its own source, keeps its files, and says where", async () => {
  const { project } = await ownSource("own-yes");
  const before = await readNotes(project);

  const removed = await runCli(project, "remove", "my-notes", "-p", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stdout).toContain(`my-notes: no longer tracked, files kept in ${NOTES}\n`);
  expect(removed.stderr).toBe("");
  expect(await readLockJson(project)).toEqual({});
  expect(await readNotes(project)).toBe(before);
  expect(await readFile(join(project, NOTES, "todo.txt"), "utf8")).toBe("only here\n");

  const installed = await runCli(project, "install", "-y");

  expect(installed.exitCode).toBe(0);
  expect(installed.stdout + installed.stderr).not.toContain("my-notes");
  expect(await readNotes(project)).toBe(before);
  await adoptAll(project);
  expect(Object.keys(await readLockJson(project))).toEqual(["my-notes"]);
});

test("remove --purge deletes the files of a skill that is its own source, after a warning", async () => {
  const { project } = await ownSource("own-purge");

  const unconfirmed = await runCli(project, "remove", "my-notes", "--purge");
  expect(unconfirmed.exitCode).toBe(2);
  expect(existsSync(join(project, NOTES))).toBe(true);

  const removed = await runCli(project, "remove", "my-notes", "--purge", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stderr).toContain("my-notes has no other source. This folder is the only copy:");
  expect(removed.stderr).toMatch(/my-notes\n.*--purge deletes the files and cannot be undone\.\n/u);
  expect(removed.stdout).toContain("my-notes: removed from claude");
  expect(existsSync(join(project, NOTES))).toBe(false);
  expect(await readLockJson(project)).toEqual({});
});

test("remove without -y or a terminal names both ways to go on and changes nothing", async () => {
  const { project } = await ownSource("own-no-terminal");

  const stopped = await runCli(project, "remove", "my-notes");

  expect(stopped.exitCode).toBe(2);
  expect(stopped.stderr).toContain("Pass -y to keep these files, or -y --purge to delete them.");
  expect(Object.keys(await readLockJson(project))).toEqual(["my-notes"]);
  expect(existsSync(join(project, NOTES))).toBe(true);
});

const OWN_QUESTION = "Remove my-notes (project)?";
const DOWN = "\u001b[B";

test.each([
  { choice: "Enter", send: "\r", files: true, recorded: [] },
  { choice: "Delete the files", send: `${DOWN}\r`, files: false, recorded: [] },
  { choice: "Cancel", send: `${DOWN}${DOWN}\r`, files: true, recorded: ["my-notes"] },
])("in a terminal, $choice decides about the only copy", async ({ choice, send, ...left }) => {
  const { project } = await ownSource(`own-ask-${choice.replaceAll(" ", "-")}`);

  const result = await runTerminal(project, [{ on: OWN_QUESTION, send }], "remove", "my-notes");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("This folder is the only copy:");
  expect(existsSync(join(project, NOTES, "todo.txt"))).toBe(left.files);
  expect(Object.keys(await readLockJson(project))).toEqual([...left.recorded]);
  if (choice === "Cancel") expect(result.stdout).toContain("Nothing removed.");
});

test("remove --all -y keeps the only copy and deletes a skill that has another source", async () => {
  const { project, source } = await ownSource("own-mixed-yes");
  await addLink(project, source, "grilling");

  const removed = await runCli(project, "remove", "--all", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stdout).toContain("grilling: removed from claude");
  expect(removed.stdout).toContain("Removed 2 skills (project).");
  expect(existsSync(join(project, NOTES, "todo.txt"))).toBe(true);
  expect(existsSync(join(project, ".claude", "skills", "grilling"))).toBe(false);
  expect(existsSync(join(project, ".niksi", "skills", "grilling"))).toBe(false);
  expect(await readLockJson(project)).toEqual({});
});

test("a batch asks once about the only copies and once about the rest, and each answer holds for its own skills", async () => {
  const { project, source } = await ownSource("own-mixed-ask");
  await addLink(project, source, "grilling");
  await addLink(project, source, "implement");

  const result = await runTerminal(
    project,
    [
      { on: OWN_QUESTION, send: `${DOWN}\r` },
      { on: "Remove grilling, implement (project)?", send: "n\r" },
    ],
    "remove",
    "--all",
  );

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("Removed 1 of 3 skills (project). 2 declined.");
  expect(existsSync(join(project, NOTES))).toBe(false);
  expect(existsSync(join(project, ".claude", "skills", "grilling"))).toBe(true);
  expect(Object.keys(await readLockJson(project)).toSorted()).toEqual(["grilling", "implement"]);
});

test("remove says nothing about discarded edits for files it keeps", async () => {
  const { project } = await ownSource("own-edited");
  await writeFile(join(project, NOTES, "todo.txt"), "edited since\n");

  const removed = await runCli(project, "remove", "my-notes", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stderr).not.toContain("modified since install");
  expect(await readFile(join(project, NOTES, "todo.txt"), "utf8")).toBe("edited since\n");
});

test("remove keeps every copy of a skill in two agent directories", async () => {
  const { project } = await setup("own-two-agents");
  const other = join(".agents", "skills", "my-notes");
  await makeSkill(join(project, ".claude", "skills"), "my-notes");
  await makeSkill(join(project, ".agents", "skills"), "my-notes");
  await adoptAll(project);

  const removed = await runCli(project, "remove", "my-notes", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stdout).toContain(NOTES);
  expect(removed.stdout).toContain(other);
  expect(existsSync(join(project, NOTES, "SKILL.md"))).toBe(true);
  expect(existsSync(join(project, other, "SKILL.md"))).toBe(true);
});

test("remove keeps a link to the only copy, and names the folder it leads to", async () => {
  const { project } = await setup("own-linked");
  const real = join(".agents", "skills", "my-notes");
  await makeSkill(join(project, ".agents", "skills"), "my-notes");
  await mkdir(join(project, ".claude", "skills"), { recursive: true });
  await symlink("../../.agents/skills/my-notes", join(project, NOTES));
  await adoptAll(project);

  const removed = await runCli(project, "remove", "my-notes", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stdout).toContain(`files kept in ${real}\n`);
  expect((await lstat(join(project, NOTES))).isSymbolicLink()).toBe(true);
  expect(existsSync(join(project, NOTES, "SKILL.md"))).toBe(true);
});

test("remove -g keeps a global skill that is its own source", async () => {
  const home = join(tmp, "own-global-home");
  const run = cliRunner(home);
  const dir = join(home, ".claude", "skills", "my-notes");
  await makeSkill(join(home, ".claude", "skills"), "my-notes");
  expect((await run(home, "adopt", "--all", "-g", "-y")).exitCode).toBe(0);

  const removed = await run(home, "remove", "my-notes", "-g", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stdout).toContain("my-notes: no longer tracked, files kept in ");
  expect(existsSync(join(dir, "SKILL.md"))).toBe(true);
  expect((await run(home, "install", "-g", "-y")).exitCode).toBe(0);
  expect(existsSync(join(dir, "SKILL.md"))).toBe(true);
  expect(JSON.parse((await run(home, "list", "-g", "--json")).stdout).skills).toEqual([]);
});

test("remove deletes the copy of a local source elsewhere, and keeps the copy once that source is gone", async () => {
  const { project, source } = await setup("local-elsewhere");
  await rm(join(project, ".git"), { recursive: true });
  await Bun.$`git init -q ${project}`.quiet();
  await addLink(project, source, "grilling");
  await addLink(project, source, "wayfinder");
  const canonical = (name: string): string => join(project, ".niksi", "skills", name);

  expect((await runCli(project, "remove", "grilling", "-y")).exitCode).toBe(0);
  expect(existsSync(canonical("grilling"))).toBe(false);
  expect(existsSync(join(source, "grilling", "SKILL.md"))).toBe(true);

  await rename(source, `${source}-moved`);
  const removed = await runCli(project, "remove", "wayfinder", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stdout).toContain(
    `wayfinder: no longer tracked, files kept in ${join(".niksi", "skills", "wayfinder")}\n`,
  );
  expect(removed.stdout).toContain("Stopped hiding 1 kept link from Git");
  expect(await readLockJson(project)).toEqual({});
  expect((await runCli(project, "install", "-y")).exitCode).toBe(0);
  expect(existsSync(join(canonical("wayfinder"), "SKILL.md"))).toBe(true);
  expect(existsSync(join(project, ".claude", "skills", "wayfinder", "SKILL.md"))).toBe(true);
});

test("remove deletes a link to a source elsewhere and leaves that source alone", async () => {
  const { project, source } = await setup("link-to-source");
  const flags = ["-p", "--copy", "--agent", "claude", "-y"];
  const added = await runCli(project, "add", source, "grilling", ...flags);
  expect(added.exitCode).toBe(0);
  const copy = join(project, ".claude", "skills", "grilling");
  await rm(copy, { recursive: true });
  await symlink(join(source, "grilling"), copy);

  const removed = await runCli(project, "remove", "grilling", "-y");

  expect(removed.exitCode).toBe(0);
  expect(await lstat(copy).catch(() => null)).toBeNull();
  expect(existsSync(join(source, "grilling", "SKILL.md"))).toBe(true);
});

test("remove drops the entry of an own-source skill whose files are already gone", async () => {
  const { project } = await ownSource("own-missing");
  await rm(join(project, NOTES), { recursive: true });

  const removed = await runCli(project, "remove", "my-notes", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stdout).not.toContain("files kept");
  expect(await readLockJson(project)).toEqual({});
});

test.skipIf(process.getuid?.() === 0)(
  "remove keeps the entry while the install record of a kept skill can't be deleted",
  async () => {
    const { project } = await ownSource("own-read-only");
    const records = join(project, ".niksi", "installed");
    await chmod(records, 0o555);

    const removed = await runCli(project, "remove", "my-notes", "-y");
    await chmod(records, 0o755);

    expect(removed.exitCode).toBe(1);
    expect(removed.stderr).toContain("my-notes: cannot delete");
    expect(Object.keys(await readLockJson(project))).toEqual(["my-notes"]);
    expect(existsSync(join(project, NOTES, "SKILL.md"))).toBe(true);
  },
);

test("remove keeps a copy whose source the same run deleted", async () => {
  const { project, source } = await setup("chained-source");
  await makeSkill(join(source, "grilling"), "nested");
  const flags = ["-p", "--copy", "--agent", "claude", "-y"];
  expect((await runCli(project, "add", source, "grilling", ...flags)).exitCode).toBe(0);
  const inner = join(project, ".claude", "skills", "grilling");
  const nested = join(inner, "nested");
  expect((await runCli(project, "add", nested, "nested", ...flags)).exitCode).toBe(0);

  const removed = await runCli(project, "remove", "grilling", "nested", "-y");

  expect(removed.exitCode).toBe(0);
  expect(existsSync(inner)).toBe(false);
  expect(existsSync(join(project, ".claude", "skills", "nested", "SKILL.md"))).toBe(true);
  expect(removed.stdout).toContain("nested: no longer tracked, files kept in");
  expect(await readLockJson(project)).toEqual({});
});

// Records the skill as one that came from GitHub, so no test needs the network.
const recordFromGitHub = async (project: string, repo: string, names: string[]): Promise<void> => {
  const file = join(project, "niksi-lock.json");
  const lock = JSON.parse(await readFile(file, "utf8"));
  for (const name of names) {
    Object.assign(lock.skills[name], {
      source: `https://github.com/${repo}`,
      path: name,
      commit: "a".repeat(40),
      branch: "main",
    });
  }
  await writeFile(file, JSON.stringify(lock));
};

const fromGitHub = async (name: string): Promise<{ project: string; source: string }> => {
  const made = await setup(name);
  await makeSkill(made.source, "planner");
  for (const skill of ["grilling", "implement", "wayfinder", "planner"]) {
    await addLink(made.project, made.source, skill);
  }
  await recordFromGitHub(made.project, "owner/repo", ["grilling", "implement", "wayfinder"]);
  await recordFromGitHub(made.project, "owner/repo-two", ["planner"]);
  return made;
};

const linked = (project: string, name: string): boolean =>
  existsSync(join(project, ".claude", "skills", name));

test("remove owner/repo names every skill from that source, and Enter removes none", async () => {
  const { project } = await fromGitHub("source-ask");
  expect((await runCli(project, "disable", "wayfinder", "-y")).exitCode).toBe(0);
  const question = "Remove grilling, implement, wayfinder (project)?";

  const declined = await runTerminal(
    project,
    [{ on: question, send: "\r" }],
    "remove",
    "owner/repo",
  );

  expect(declined.exitCode).toBe(0);
  expect(declined.stdout).toContain("Nothing removed.");
  expect(Object.keys(await readLockJson(project))).toHaveLength(4);
  expect(linked(project, "grilling")).toBe(true);

  const removed = await runTerminal(
    project,
    [{ on: question, send: "y\r" }],
    "remove",
    "owner/repo",
  );

  expect(removed.exitCode).toBe(0);
  expect(removed.stdout).toContain("Removed 3 skills (project).");
  expect(Object.keys(await readLockJson(project))).toEqual(["planner"]);
  expect(linked(project, "grilling")).toBe(false);
  expect(linked(project, "implement")).toBe(false);
  expect(linked(project, "planner")).toBe(true);
});

test("remove takes a source and names together, and counts a skill that both select once", async () => {
  const { project } = await fromGitHub("source-and-name");

  const removed = await runCli(project, "remove", "grilling", "owner/repo", "planner", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stdout.match(/grilling: removed/gu)).toHaveLength(1);
  expect(removed.stdout).toContain("Removed 4 skills (project).");
  expect(await readLockJson(project)).toEqual({});
});

test.each([
  { args: ["owner/other"], exitCode: 1 },
  { args: ["grilling", "owner/other"], exitCode: 1 },
  { args: ["owner/repo", "grillin"], exitCode: 1 },
  { args: ["grill/ing"], exitCode: 1 },
  { args: ["./grilling"], exitCode: 1 },
  { args: ["grilling/"], exitCode: 1 },
  { args: ["owner"], exitCode: 1 },
  { args: ["repo"], exitCode: 1 },
  { args: ["constructor"], exitCode: 1 },
  { args: [""], exitCode: 1 },
  { args: ["owner/repo@v1"], exitCode: 2 },
  { args: ["owner/repo/grilling"], exitCode: 2 },
])("remove $args exits $exitCode and changes nothing", async ({ args, exitCode }) => {
  const { project } = await fromGitHub(
    `source-refused-${args.join("+").replaceAll(/[/@]/gu, "_")}`,
  );
  const before = await readFile(join(project, "niksi-lock.json"), "utf8");

  const refused = await runCli(project, "remove", ...args, "-y");

  expect(refused.exitCode).toBe(exitCode);
  expect(await readFile(join(project, "niksi-lock.json"), "utf8")).toBe(before);
  for (const name of ["grilling", "implement", "wayfinder", "planner"]) {
    expect(linked(project, name)).toBe(true);
  }
});

test("a name wins over a folder of the same name, and ./ makes it a source", async () => {
  const { project, source } = await setup("name-or-folder");
  const inside = join(project, "grilling");
  await makeSkill(inside, "implement");
  await addLink(project, source, "grilling");
  await addLink(project, inside, "implement");

  expect((await runCli(project, "remove", "./grilling", "-y")).exitCode).toBe(0);
  expect(Object.keys(await readLockJson(project))).toEqual(["grilling"]);
  expect(existsSync(join(inside, "implement", "SKILL.md"))).toBe(true);

  expect((await runCli(project, "remove", "grilling", "-y")).exitCode).toBe(0);
  expect(await readLockJson(project)).toEqual({});
});

test("remove ./ -y keeps the files of every skill that is its own source", async () => {
  const { project, source } = await ownSource("source-own");
  await makeSkill(join(project, ".claude", "skills"), "my-plans");
  await adoptAll(project);
  await addLink(project, source, "grilling");

  const removed = await runCli(project, "remove", "./", "-y");

  expect(removed.exitCode).toBe(0);
  expect(removed.stdout).toContain("my-notes: no longer tracked, files kept in ");
  expect(removed.stdout).toContain("my-plans: no longer tracked, files kept in ");
  expect(existsSync(join(project, NOTES, "todo.txt"))).toBe(true);
  expect(existsSync(join(project, ".claude", "skills", "my-plans", "SKILL.md"))).toBe(true);
  expect(Object.keys(await readLockJson(project))).toEqual(["grilling"]);
});

test("a source with skills of both kinds asks about the only copies and the rest apart", async () => {
  const { project } = await ownSource("source-mixed");
  await makeSkill(join(project, "shared"), "grilling");
  await addLink(project, join(project, "shared"), "grilling");

  const result = await runTerminal(
    project,
    [
      { on: OWN_QUESTION, send: "\r" },
      { on: "Remove grilling (project)?", send: "\r" },
    ],
    "remove",
    "./",
  );

  expect(result.exitCode).toBe(0);
  expect(existsSync(join(project, NOTES, "todo.txt"))).toBe(true);
  expect(Object.keys(await readLockJson(project))).toEqual(["grilling"]);
  expect(linked(project, "grilling")).toBe(true);
});

test.each(["remove", "disable"])(
  "%s refuses a directory that holds the home directory, and still takes ./",
  async (command) => {
    const project = join(tmp, `wide-${command}`, "project");
    await mkdir(join(project, ".git"), { recursive: true });
    await makeSkill(join(project, "lib"), "grilling");
    await addLink(project, "./lib", "grilling");
    const before = await readFile(join(project, "niksi-lock.json"), "utf8");

    for (const wide of ["/", "//", "/.", "~/", `${tmp}/`, `${tmp}/..`]) {
      const refused = await runCli(project, command, "grilling", wide, "-y");
      expect(refused.exitCode).toBe(2);
      expect(refused.stderr).toContain("empty variable");
      expect(await readFile(join(project, "niksi-lock.json"), "utf8")).toBe(before);
      expect(linked(project, "grilling")).toBe(true);
    }
    for (const nothing of ["", ".", "..", "~"]) {
      expect((await runCli(project, command, nothing, "-y")).exitCode).toBe(1);
      expect(linked(project, "grilling")).toBe(true);
    }

    expect((await runCli(project, command, "./", "-y")).exitCode).toBe(0);
    expect(linked(project, "grilling")).toBe(false);
  },
);

test("remove ~/ works when a skill was recorded from the home directory itself", async () => {
  const home = join(tmp, "home-source");
  const run = cliRunner(home);
  const project = join(home, "project");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(join(home, "skills"), "grilling");
  const added = await run(project, "add", "~/", "grilling", "-p", "--agent", "claude", "-y");
  expect(added.exitCode).toBe(0);

  expect((await run(project, "remove", "~/", "-y")).exitCode).toBe(0);

  expect(await readLockJson(project)).toEqual({});
  expect(existsSync(join(home, "skills", "grilling", "SKILL.md"))).toBe(true);
});
