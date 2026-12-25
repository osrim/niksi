import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  appendFile,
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
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-nested-cli-test-")));
  process.env.HOME = tmp;
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  runCli = cliRunner(tmp);
  runTerminal = terminalRunner(tmp);
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const PARENT = join(".claude", "skills", "zparent");
const COPY = ["-p", "--copy", "--agent", "claude", "-y"];
const LINK = ["-p", "--agent", "claude", "-y"];
const MINE = "only here\n";

const succeed = async (project: string, ...args: string[]): Promise<string> => {
  const result = await runCli(project, ...args);
  expect(result.exitCode, result.stderr).toBe(0);
  return result.stdout;
};

const setup = async (name: string): Promise<{ project: string; source: string }> => {
  const project = join(tmp, name, "project");
  const source = join(tmp, name, "source");
  await mkdir(join(project, ".git"), { recursive: true });
  for (const skill of ["zparent", "achild"]) await makeSkill(source, skill);
  return { project, source };
};

const entries = async (project: string): Promise<Record<string, { disabled?: boolean }>> =>
  JSON.parse(await readFile(join(project, "niksi-lock.json"), "utf8")).skills;

const text = (path: string): Promise<string> => readFile(join(path, "SKILL.md"), "utf8");

// The source of `achild` is a folder that its author wrote inside the copy of `zparent`.
const sourceInside = async (name: string): Promise<string> => {
  const { project, source } = await setup(name);
  await succeed(project, "add", source, "zparent", ...COPY);
  await makeSkill(join(project, PARENT), "achild", MINE);
  await succeed(project, "add", join(project, PARENT, "achild"), ...COPY);
  return project;
};

// `achild` is installed inside `zparent`, and its source is gone.
const copyInside = async (name: string, ...flags: string[]): Promise<string> => {
  const { project, source } = await setup(name);
  await succeed(project, "add", source, "zparent", ...flags);
  await succeed(project, "add", source, "achild", "-p", "--copy", "--path", PARENT, "-y");
  await rename(join(source, "achild"), join(source, "..", "moved"));
  return project;
};

const ORDERS = [["achild", "zparent"], ["zparent", "achild"], ["--all"]];

test.each(ORDERS)("remove %s %s keeps a source that lies in another folder", async (...names) => {
  const project = await sourceInside(`source-${names.join("-")}`);

  const stdout = await succeed(project, "remove", ...names, "-y");

  expect(await text(join(project, PARENT, "achild"))).toEndWith(MINE);
  expect(stdout).toContain(
    `zparent: no longer tracked, files kept in ${PARENT}, because achild needs them\n`,
  );
  expect(stdout).toContain("achild: removed from claude");
  expect(await entries(project)).toEqual({});
  await succeed(project, "install");
  expect(await text(join(project, PARENT, "achild"))).toEndWith(MINE);
});

test.each(ORDERS)("disable %s %s keeps a source that lies in another folder", async (...names) => {
  const project = await sourceInside(`disable-source-${names.join("-")}`);

  const result = await runCli(project, "disable", ...names, "-y");

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("zparent: achild needs files in it");
  expect(result.stderr).toContain("Run `nik remove zparent -p` to stop tracking it");
  expect(await text(join(project, PARENT, "achild"))).toEndWith(MINE);
  const { achild, zparent } = await entries(project);
  expect([achild?.disabled, zparent?.disabled]).toEqual([true, undefined]);
  await succeed(project, "enable", "achild");
});

test.each(ORDERS)("remove %s %s keeps an only copy inside another folder", async (...names) => {
  const project = await copyInside(`copy-${names.join("-")}`, ...COPY);
  const before = await text(join(project, PARENT, "achild"));

  const stdout = await succeed(project, "remove", ...names, "-y");

  expect(await text(join(project, PARENT, "achild"))).toBe(before);
  expect(stdout).toContain(`achild: no longer tracked, files kept in ${join(PARENT, "achild")}\n`);
  expect(stdout).toContain(`files kept in ${PARENT}, because achild needs them\n`);
  expect(await entries(project)).toEqual({});
});

test.each(ORDERS)("disable %s %s keeps an only copy inside another folder", async (...names) => {
  const project = await copyInside(`disable-copy-${names.join("-")}`, ...COPY);

  const result = await runCli(project, "disable", ...names, "-y");

  expect(result.exitCode).toBe(1);
  expect(existsSync(join(project, PARENT, "achild", "SKILL.md"))).toBe(true);
  const { achild, zparent } = await entries(project);
  expect([achild?.disabled, zparent?.disabled]).toEqual([undefined, undefined]);
});

test("removing or disabling only the parent leaves a skill that is not selected", async () => {
  for (const [name, flags] of Object.entries({ link: LINK, copy: COPY })) {
    const project = await copyInside(`parent-only-${name}`, ...flags);
    const child = join(project, PARENT, "achild");

    const disabled = await runCli(project, "disable", "zparent", "-y");
    expect(disabled.exitCode).toBe(1);
    expect(existsSync(join(child, "SKILL.md"))).toBe(true);

    const purged = await runCli(project, "remove", "zparent", "--purge", "-y");
    expect(purged.exitCode).toBe(1);
    expect(purged.stderr).toContain("zparent: not removed, because achild needs files in");
    expect(existsSync(join(child, "SKILL.md"))).toBe(true);
    expect(Object.keys(await entries(project)).toSorted()).toEqual(["achild", "zparent"]);

    expect(await succeed(project, "remove", "zparent", "-y")).toContain(
      "because achild needs them",
    );
    expect(existsSync(join(child, "SKILL.md"))).toBe(true);
    expect(Object.keys(await entries(project))).toEqual(["achild"]);
  }
});

test("--purge deletes nested skills when it names each of them", async () => {
  for (const make of [sourceInside, (name: string) => copyInside(name, ...COPY)]) {
    const project = await make(`purge-both-${make.name || "copy"}`);

    await succeed(project, "remove", "achild", "zparent", "--purge", "-y");

    expect(existsSync(join(project, PARENT))).toBe(false);
    expect(await entries(project)).toEqual({});
  }
});

test("the choice to delete covers only the skills in its question", async () => {
  const project = await copyInside("choice", ...COPY);
  await makeSkill(join(project, PARENT, "achild"), "inner", MINE);
  await succeed(project, "add", join(project, PARENT, "achild", "inner"), ...COPY);

  const result = await runTerminal(
    project,
    [{ on: "Remove achild (project)?", send: "\u001b[B\r" }],
    "remove",
    "achild",
  );

  expect(result.exitCode).toBe(1);
  expect(result.stdout).toContain("achild: not removed, because inner needs files in");
  expect(await text(join(project, PARENT, "achild", "inner"))).toEndWith(MINE);
  expect(Object.keys(await entries(project)).toSorted()).toEqual(["achild", "inner", "zparent"]);
});

test("a source is no other source when its SKILL.md leads into the installed copy", async () => {
  const { project, source } = await setup("linked-file");
  await succeed(project, "add", source, "zparent", ...LINK);
  const installed = join(project, ".niksi", "skills", "zparent", "SKILL.md");
  const original = join(source, "zparent", "SKILL.md");
  await rm(original);
  await symlink(installed, original);
  const before = await readFile(original, "utf8");

  expect((await runCli(project, "disable", "zparent", "-y")).exitCode).toBe(1);
  expect(await readFile(original, "utf8")).toBe(before);
  expect(await succeed(project, "remove", "zparent", "-y")).toContain("files kept in");
  expect(await readFile(original, "utf8")).toBe(before);
});

test("a source is no other source when its SKILL.md is a directory", async () => {
  const { project, source } = await setup("directory-file");
  await succeed(project, "add", source, "zparent", ...LINK);
  const installed = join(project, ".niksi", "skills", "zparent");
  await rm(join(source, "zparent", "SKILL.md"));
  await mkdir(join(source, "zparent", "SKILL.md"));

  expect((await runCli(project, "disable", "zparent", "-y")).exitCode).toBe(1);
  expect(await succeed(project, "remove", "zparent", "-y")).toContain("files kept in");
  expect(existsSync(join(installed, "SKILL.md"))).toBe(true);
});

const dropEntry = async (project: string, name: string): Promise<void> => {
  const file = join(project, "niksi-lock.json");
  const lock = JSON.parse(await readFile(file, "utf8"));
  delete lock.skills[name];
  await writeFile(file, JSON.stringify(lock));
};

test("install removes an ordinary dropped skill, and keeps an only copy", async () => {
  const { project, source } = await setup("dropped-source");
  await succeed(project, "add", source, "--all", ...LINK);
  const original = join(source, "zparent", "SKILL.md");
  await rm(original);
  await symlink(join(project, ".niksi", "skills", "zparent", "SKILL.md"), original);
  const before = await readFile(original, "utf8");
  for (const name of ["achild", "zparent"]) await dropEntry(project, name);

  const stdout = await succeed(project, "install", "-y");

  expect(stdout).toContain("Removed 1 skill that niksi-lock.json no longer has: achild");
  expect(stdout).toContain("Kept 1 skill that niksi-lock.json no longer has: zparent");
  expect(existsSync(join(project, ".niksi", "skills", "achild"))).toBe(false);
  expect(existsSync(join(project, ".claude", "skills", "achild"))).toBe(false);
  expect(await readFile(original, "utf8")).toBe(before);
});

test("install keeps a dropped skill whose folder holds the copy of another", async () => {
  const { project, source } = await setup("dropped-parent");
  await makeSkill(join(source, "zparent"), "achild");
  await succeed(project, "add", source, "zparent", ...LINK);
  await succeed(project, "add", join(source, "achild"), "-p", "--copy", "--path", "vendor", "-y");
  const file = join(project, "niksi-lock.json");
  const lock = JSON.parse(await readFile(file, "utf8"));
  lock.skills.achild.copyPath = ".niksi/skills/zparent";
  delete lock.skills.zparent;
  await writeFile(file, JSON.stringify(lock));
  await rename(join(source, "achild"), join(source, "..", "moved"));

  const result = await runCli(project, "install");

  expect(result.stdout).toContain("These skills need files in its folder: achild");
  const child = join(project, ".niksi", "skills", "zparent", "achild");
  expect(existsSync(join(child, "SKILL.md"))).toBe(true);
});

test("install and remove keep what an untracked skill folder links to", async () => {
  const { project, source } = await setup("untracked-reader");
  await succeed(project, "add", source, "--all", ...LINK);
  const mine = join(project, ".claude", "skills", "my-notes");
  await makeSkill(join(project, ".claude", "skills"), "my-notes");
  for (const name of ["zparent", "achild"]) {
    await symlink(join("..", "..", "..", ".niksi", "skills", name), join(mine, name));
  }
  await dropEntry(project, "zparent");

  expect(await succeed(project, "install")).toContain(
    "These skills need files in its folder: my-notes",
  );
  expect(await succeed(project, "remove", "achild", "-y")).toContain("because my-notes needs them");

  for (const name of ["zparent", "achild"]) {
    expect(existsSync(join(mine, name, "SKILL.md"))).toBe(true);
  }
});

const REWRITES = {
  update: ["update", "zparent", "-y"],
  add: ["add", "SOURCE", ...COPY],
  "install -y": ["install", "-y"],
};

test.each(Object.entries(REWRITES))(
  "%s writes no version that drops the files of another skill",
  async (name, args) => {
    const makes = { source: sourceInside, copy: (at: string) => copyInside(at, ...COPY) };
    for (const [what, make] of Object.entries(makes)) {
      const project = await make(`rewrite-${name.replace(" ", "")}-${what}`);
      const source = join(project, "..", "source", "zparent");
      if (name !== "install -y") await makeSkill(join(source, ".."), "zparent", "next version\n");
      const child = await text(join(project, PARENT, "achild"));
      const parent = await text(join(project, PARENT));

      const result = await runCli(project, ...args.map((arg) => (arg === "SOURCE" ? source : arg)));

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(
        `zparent: not written, because achild needs files in ${PARENT} that would be lost.`,
      );
      expect(await text(join(project, PARENT, "achild"))).toBe(child);
      expect(await text(join(project, PARENT))).toBe(parent);
    }
  },
);

test("update writes a version that still has the file another skill links to, and no other", async () => {
  const { project, source } = await setup("linked-update");
  await writeFile(join(source, "zparent", "extra.md"), MINE);
  await succeed(project, "add", source, "zparent", ...LINK);
  const mine = join(project, ".claude", "skills", "my-notes");
  await makeSkill(join(project, ".claude", "skills"), "my-notes");
  const installed = join(project, ".niksi", "skills", "zparent");
  await symlink(join(installed, "extra.md"), join(mine, "ref.md"));
  await makeSkill(source, "zparent", "second version\n");

  await succeed(project, "update", "zparent", "-y");
  expect(await text(installed)).toEndWith("second version\n");

  await rm(join(source, "zparent", "extra.md"));
  expect((await runCli(project, "update", "zparent", "-y")).exitCode).toBe(1);
  expect(await readFile(join(mine, "ref.md"), "utf8")).toBe(MINE);
});

test("update keeps the .git and node_modules of a skill that is its own source", async () => {
  const { project } = await setup("own-checkout");
  const notes = join(project, ".claude", "skills", "my-notes");
  await makeSkill(join(project, ".claude", "skills"), "my-notes");
  await mkdir(join(notes, ".git"));
  await writeFile(join(notes, ".git", "HEAD"), MINE);
  await mkdir(join(notes, "node_modules"));
  await writeFile(join(notes, "node_modules", "x"), MINE);
  await succeed(project, "adopt", "--all", "-p", "-y");
  await appendFile(join(notes, "SKILL.md"), "newer\n");

  await succeed(project, "update", "my-notes", "-y");

  expect(await readFile(join(notes, ".git", "HEAD"), "utf8")).toBe(MINE);
  expect(await readFile(join(notes, "node_modules", "x"), "utf8")).toBe(MINE);
  expect(await text(notes)).toEndWith("newer\n");
  expect(await succeed(project, "install")).toContain("1 already present");
});

test("remove keeps the entry while a symlink hides the install record of a kept skill", async () => {
  const { project, source } = await setup("hidden-record");
  await succeed(project, "add", source, "--all", ...LINK);
  await rename(join(source, "zparent"), join(source, "..", "moved"));
  const records = join(project, ".niksi", "installed");
  await rename(records, join(project, ".niksi", "records"));
  await symlink("records", records);

  const refused = await runCli(project, "remove", "zparent", "-y");

  expect(refused.exitCode).toBe(1);
  expect(refused.stderr).toContain("zparent: cannot delete");
  expect(Object.keys(await entries(project)).toSorted()).toEqual(["achild", "zparent"]);
  expect(existsSync(join(project, ".niksi", "records", "zparent.json"))).toBe(true);

  await rm(records);
  await rename(join(project, ".niksi", "records"), records);
  await succeed(project, "remove", "zparent", "-y");
  await succeed(project, "install", "-y");
  expect((await lstat(join(project, ".niksi", "skills", "zparent"))).isDirectory()).toBe(true);
});

test("messages name the folder that is the current directory", async () => {
  const { project } = await setup("inside");
  await makeSkill(join(project, ".claude", "skills"), "my-notes");
  await succeed(project, "adopt", "--all", "-p", "-y");

  const inside = join(project, ".claude", "skills", "my-notes");
  const stdout = await succeed(inside, "remove", "my-notes", "-p", "-y");

  expect(stdout).toMatch(/files kept in \S+my-notes\n/u);
});

test("--purge still says that an edited skill loses its edits", async () => {
  const { project } = await setup("edited-purge");
  const notes = join(project, ".claude", "skills", "my-notes");
  await makeSkill(join(project, ".claude", "skills"), "my-notes");
  await succeed(project, "adopt", "--all", "-p", "-y");
  await appendFile(join(notes, "SKILL.md"), MINE);

  const removed = await runCli(project, "remove", "my-notes", "--purge", "-y");

  expect(removed.stderr).toContain("1 skill modified since install: my-notes");
  expect(existsSync(notes)).toBe(false);
});

test("the note about mentions is the same with and without -y, and leaves out the selection", async () => {
  const { project, source } = await setup("mentions");
  await makeSkill(source, "wayfinder", "Hand off to /zparent and /achild.\n");
  await succeed(project, "add", source, "--all", ...LINK);
  await rename(join(source, "wayfinder"), join(source, "..", "moved-wayfinder"));
  await rename(join(source, "zparent"), join(source, "..", "moved-zparent"));

  const both = await runCli(project, "remove", "wayfinder", "achild");
  expect(both.stderr).not.toContain("is referenced by");
  const asked = await runCli(project, "remove", "zparent");
  expect(asked.stderr).toContain("zparent is referenced by wayfinder");
  const removed = await runCli(project, "remove", "zparent", "-y");
  expect(removed.stderr).toContain("zparent is referenced by wayfinder");
});
