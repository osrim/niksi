import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import {
  appendFile,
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

const disabledIn = async (project: string): Promise<Record<string, boolean>> =>
  Object.fromEntries(
    Object.entries(await entries(project)).map(([name, entry]) => [name, entry.disabled === true]),
  );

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
    `zparent: no longer tracked, files kept in ${PARENT}, because another skill lies in ${join(PARENT, "achild")}\n`,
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
  expect(result.stderr).toContain("zparent: another skill lies in");
  expect(result.stderr).toContain("Run `nik remove zparent -p` to stop tracking it");
  expect(await text(join(project, PARENT, "achild"))).toEndWith(MINE);
  expect(await disabledIn(project)).toEqual({ achild: true, zparent: false });
  await succeed(project, "enable", "achild");
});

test.each(ORDERS)("remove %s %s keeps an only copy inside another folder", async (...names) => {
  const project = await copyInside(`copy-${names.join("-")}`, ...COPY);
  const before = await text(join(project, PARENT, "achild"));

  const stdout = await succeed(project, "remove", ...names, "-y");

  expect(await text(join(project, PARENT, "achild"))).toBe(before);
  expect(stdout).toContain(`achild: no longer tracked, files kept in ${join(PARENT, "achild")}\n`);
  expect(stdout).toContain(`files kept in ${PARENT}, because another skill lies in`);
  expect(await entries(project)).toEqual({});
});

test.each(ORDERS)("disable %s %s keeps an only copy inside another folder", async (...names) => {
  const project = await copyInside(`disable-copy-${names.join("-")}`, ...COPY);

  const result = await runCli(project, "disable", ...names, "-y");

  expect(result.exitCode).toBe(1);
  expect(existsSync(join(project, PARENT, "achild", "SKILL.md"))).toBe(true);
  expect(await disabledIn(project)).toEqual({ achild: false, zparent: false });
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
    expect(purged.stderr).toContain("zparent: not removed, because another skill lies in");
    expect(existsSync(join(child, "SKILL.md"))).toBe(true);
    expect(Object.keys(await entries(project)).toSorted()).toEqual(["achild", "zparent"]);

    expect(await succeed(project, "remove", "zparent", "-y")).toContain(
      "because another skill lies in",
    );
    expect(existsSync(join(child, "SKILL.md"))).toBe(true);
    expect(Object.keys(await entries(project))).toEqual(["achild"]);
  }
});

test.each(ORDERS)("remove %s %s --purge deletes a nested copy and its parent", async (...names) => {
  const project = await copyInside(`purge-${names.join("-")}`, ...COPY);

  await succeed(project, "remove", ...names, "--purge", "-y");

  expect(existsSync(join(project, PARENT))).toBe(false);
  expect(await entries(project)).toEqual({});
});

test("--purge leaves a folder in which another skill still lies", async () => {
  const project = await sourceInside("purge-source");

  const purged = await runCli(project, "remove", "--all", "--purge", "-y");

  expect(purged.exitCode).toBe(1);
  expect(await text(join(project, PARENT, "achild"))).toEndWith(MINE);
  expect(Object.keys(await entries(project))).toEqual(["zparent"]);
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
  expect(result.stdout).toContain("achild: not removed, because another skill lies in");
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
        `zparent: not written, because another skill lies in ${join(PARENT, "achild")}.`,
      );
      expect(await text(join(project, PARENT, "achild"))).toBe(child);
      expect(await text(join(project, PARENT))).toBe(parent);
    }
  },
);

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

const LATER = {
  remove: ["remove", "zparent", "-y"],
  disable: ["disable", "zparent", "-y"],
  ...REWRITES,
};

test.each(Object.entries(LATER))(
  "%s keeps an edited child that an earlier command stopped tracking",
  async (name, args) => {
    for (const below of ["", join("node_modules", "deep")]) {
      const { project, source } = await setup(`later-${name.replace(" ", "")}-${below.length}`);
      await succeed(project, "add", source, "zparent", ...LINK);
      const root = join(".claude", "skills", "zparent", below);
      await mkdir(join(project, root), { recursive: true });
      await succeed(project, "add", source, "achild", "-p", "--copy", "--path", root, "-y");
      await rename(join(source, "achild"), join(source, "..", "moved"));
      const child = join(project, ".niksi", "skills", "zparent", below, "achild");
      await appendFile(join(child, "SKILL.md"), MINE);
      expect(await succeed(project, "remove", "achild", "-y")).toContain("files kept in");
      if (name === "update" || name === "add") {
        await makeSkill(source, "zparent", "next version\n");
      }
      if (name === "install -y") {
        await appendFile(join(project, ".niksi", "skills", "zparent", "SKILL.md"), "edit\n");
      }

      const typed = args.map((arg) => (arg === "SOURCE" ? join(source, "zparent") : arg));
      await runCli(project, ...typed.filter((arg) => arg !== "--copy"));

      expect(await text(child)).toEndWith(MINE);
    }
  },
);

test("a skill that ships a nested skill is updated and removed like any other", async () => {
  const { project, source } = await setup("shipped");
  await makeSkill(join(source, "zparent"), "inner");
  await succeed(project, "add", source, "zparent", ...LINK);
  const folder = join(project, ".niksi", "skills", "zparent");
  await appendFile(join(folder, "SKILL.md"), "edit\n");
  await rm(join(source, "zparent", "inner"), { recursive: true });
  await makeSkill(source, "zparent", "next version\n");

  await succeed(project, "update", "zparent", "-y");
  expect(existsSync(join(folder, "inner"))).toBe(false);
  await succeed(project, "remove", "zparent", "-y");
  expect(existsSync(folder)).toBe(false);
});

test("a broken lockfile of the other scope takes no protection away", async () => {
  const project = await sourceInside("broken-global");
  await mkdir(join(tmp, "niksi-home"), { recursive: true });
  const global = join(tmp, "niksi-home", "niksi-lock.json");
  await writeFile(global, "{ broken");
  try {
    await runCli(project, "remove", "zparent", "-p", "-y");
  } finally {
    await rm(global);
  }
  expect(await text(join(project, PARENT, "achild"))).toEndWith(MINE);
});

test("add from another source leaves an only copy that install kept", async () => {
  for (const shape of ["gone", "linked", "independent"]) {
    const { project, source } = await setup(`other-source-${shape}`);
    await succeed(project, "add", source, "zparent", ...LINK);
    const folder = join(project, ".niksi", "skills", "zparent");
    const original = join(source, "zparent", "SKILL.md");
    if (shape === "gone") await rename(join(source, "zparent"), join(source, "..", "moved"));
    if (shape === "linked") {
      await rm(original);
      await symlink(join(folder, "SKILL.md"), original);
    }
    const before = await text(folder);
    await dropEntry(project, "zparent");
    const elsewhere = join(tmp, `other-source-${shape}`, "elsewhere");
    await makeSkill(elsewhere, "zparent", "another skill\n");

    const added = await runCli(project, "add", elsewhere, "zparent", ...LINK);

    expect(added.exitCode).toBe(shape === "independent" ? 0 : 1);
    if (shape === "independent") expect(await text(folder)).toEndWith("another skill\n");
    else expect(await text(folder)).toBe(before);
  }
});

test.each(["remove", "disable"])(
  "%s looks at the source again when the deletion is due",
  async (command) => {
    const { project, source } = await setup(`moves-away-${command}`);
    await succeed(project, "add", source, "zparent", ...LINK);
    let asked = false;

    await spawnTerminal(
      [process.execPath, cli, command, "zparent"],
      { cwd: project, env: cliEnv(tmp) },
      (output, terminal) => {
        if (asked || !/(?:Remove|Disable) zparent \(project\)\?/u.test(output)) return;
        asked = true;
        renameSync(join(source, "zparent"), join(source, "..", "moved"));
        terminal.write("y");
      },
    );

    expect(asked).toBe(true);
    expect(await text(join(project, ".niksi", "skills", "zparent"))).toContain("zparent");
  },
);

test.each(["remove", "disable", "install"])(
  "%s takes an installed skill away after its local source changed",
  async (command) => {
    for (const flags of [LINK, COPY]) {
      if (command === "install" && flags === COPY) continue;
      const { project, source } = await setup(`developed-${command}-${flags.length}`);
      const skill = join(project, "skills", "zparent");
      await makeSkill(source, "zparent", "first version\n");
      await mkdir(join(project, "skills"));
      await rename(join(source, "zparent"), skill);
      await writeFile(join(skill, "old.md"), "dropped later\n");
      await succeed(project, "add", "./skills/zparent", ...flags);
      await rm(join(skill, "old.md"));
      await appendFile(join(skill, "SKILL.md"), MINE);
      if (command === "install") await dropEntry(project, "zparent");

      const names = command === "install" ? [] : ["zparent"];
      const result = await runCli(project, command, ...names, "-y");

      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain("only copy");
      expect(result.stdout + result.stderr).not.toContain("modified since install");
      expect(await lstat(join(project, PARENT)).catch(() => null)).toBeNull();
      expect(existsSync(join(project, ".niksi", "skills", "zparent"))).toBe(false);
      expect(await text(skill)).toEndWith(MINE);
      const { zparent } = await entries(project);
      expect(zparent?.disabled).toBe(command === "disable" ? true : undefined);
    }
  },
);

test.each(["remove", "disable", "update", "install"])(
  "%s -y warns that a file the user added goes",
  async (command) => {
    for (const extra of command === "remove" || command === "disable"
      ? ["mine.md", ".git"]
      : ["mine.md"]) {
      const { project, source } = await setup(`extra-${command}-${extra}`);
      await succeed(project, "add", source, "zparent", ...LINK);
      await writeFile(join(project, ".niksi", "skills", "zparent", extra), MINE);
      if (command === "update") await makeSkill(source, "zparent", "next version\n");
      const names = command === "install" ? [] : ["zparent"];

      const result = await runCli(project, command, ...names, "-y");

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("1 skill modified since install: zparent");
      expect(result.stderr).toContain("discard");
    }
  },
);

test("the question about an only copy says that it was edited", async () => {
  const { project } = await setup("edited-question");
  const notes = join(project, ".claude", "skills", "my-notes");
  await makeSkill(join(project, ".claude", "skills"), "my-notes");
  await succeed(project, "adopt", "--all", "-p", "-y");
  await appendFile(join(notes, "SKILL.md"), MINE);

  const { stdout } = await runTerminal(
    project,
    [{ on: "Remove my-notes (project)?", send: "\r" }],
    "remove",
    "my-notes",
  );

  expect(stdout).toContain("You edited my-notes since install.");
  expect(await text(notes)).toEndWith(MINE);
});

test.each(["remove", "disable"])(
  "%s warns about a parent's own edits, and leaves the selected child in it aside",
  async (command) => {
    for (const mine of [true, false]) {
      const { project, source } = await setup(`aside-${command}-${mine}`);
      await succeed(project, "add", source, "zparent", ...LINK);
      await succeed(project, "add", source, "achild", "-p", "--copy", "--path", PARENT, "-y");
      const folder = join(project, ".niksi", "skills", "zparent");
      if (mine) await writeFile(join(folder, "private.txt"), MINE);
      const question = command === "remove" ? "Remove achild, zparent" : "Disable achild, zparent";

      const { stdout, exitCode } = await runTerminal(
        project,
        [{ on: `${question} (project)?`, send: "y" }],
        command,
        "--all",
      );

      expect(exitCode).toBe(0);
      expect(stdout.includes("1 skill modified since install: zparent")).toBe(mine);
      expect(stdout).not.toContain("its files stay");
      expect(existsSync(folder)).toBe(false);
    }
  },
);

test.each(["remove", "disable"])(
  "%s keeps what it did not announce, and a second run takes it",
  async (command) => {
    const { project, source } = await setup(`binding-${command}`);
    await succeed(project, "add", source, "--all", ...LINK);
    const folder = join(project, ".niksi", "skills", "zparent");
    await makeSkill(folder, "mine", MINE);
    const edited = join(project, ".niksi", "skills", "achild", "late.txt");
    let asked = false;

    const { exitCode, output } = await spawnTerminal(
      [process.execPath, cli, command, "--all"],
      { cwd: project, env: cliEnv(tmp) },
      (shown, terminal) => {
        if (asked || !/(?:Remove|Disable) achild, zparent \(project\)\?/u.test(shown)) return;
        asked = true;
        rmSync(join(folder, "mine"), { recursive: true });
        writeFileSync(edited, MINE);
        terminal.write("y");
      },
    );

    expect(exitCode).toBe(1);
    expect(output).toContain(`Run \`nik ${command} zparent -p\` again`);
    expect(existsSync(join(folder, "SKILL.md"))).toBe(true);
    expect(await readFile(edited, "utf8")).toBe(MINE);
    expect(await disabledIn(project)).toEqual({ achild: false, zparent: false });

    await succeed(project, command, "--all", "-y");
    expect(existsSync(folder)).toBe(false);
  },
);

test("an edit saved while the question is open is not deleted with the only copy", async () => {
  const { project } = await setup("late-edit");
  await makeSkill(join(project, ".claude", "skills"), "my-notes");
  await succeed(project, "adopt", "--all", "-p", "-y");
  const late = join(project, ".claude", "skills", "my-notes", "late.txt");
  let asked = false;

  const { exitCode } = await spawnTerminal(
    [process.execPath, cli, "remove", "my-notes"],
    { cwd: project, env: cliEnv(tmp) },
    (shown, terminal) => {
      if (asked || !shown.includes("Cancel")) return;
      asked = true;
      writeFileSync(late, MINE);
      terminal.write("\u001b[B\r");
    },
  );

  expect(exitCode).toBe(1);
  expect(await readFile(late, "utf8")).toBe(MINE);
});

// The lockfile that a second checkout wrote and this one pulls.
const lockFrom = async (source: string, ...flags: string[]): Promise<string> => {
  const other = await mkdtemp(join(tmp, "checkout-"));
  await mkdir(join(other, ".git"));
  await succeed(other, "add", source, "zparent", ...flags);
  return readFile(join(other, "niksi-lock.json"), "utf8");
};

const PULLED = {
  install: ["install"],
  "install -y": ["install", "-y"],
  remove: ["remove", "zparent", "-y"],
  disable: ["disable", "zparent", "-y"],
  update: ["update", "zparent", "-y"],
  add: ["add", "SOURCE", "zparent", ...LINK],
};

test.each(Object.entries(PULLED))(
  "%s keeps the only copy of a skill whose source a pulled lockfile replaced",
  async (command, args) => {
    for (const isGone of [true, false]) {
      const { project, source } = await setup(`pulled-${command.replace(" ", "")}-${isGone}`);
      await succeed(project, "add", source, "zparent", ...LINK);
      const folder = join(project, ".niksi", "skills", "zparent");
      const before = await text(folder);
      const next = join(source, "..", "next");
      await makeSkill(next, "zparent", "from another source\n");
      await writeFile(join(project, "niksi-lock.json"), await lockFrom(next, ...LINK));
      if (command === "update" || command === "add") {
        await makeSkill(next, "zparent", "a further version\n");
      }
      if (isGone) await rename(join(source, "zparent"), join(source, "..", "moved"));

      await runCli(project, ...args.map((arg) => (arg === "SOURCE" ? next : arg)));

      const after = existsSync(folder) ? await text(folder) : undefined;
      if (isGone) expect(after).toBe(before);
      else expect(after).not.toBe(before);
    }
  },
);

test("a disabled entry from another source does not let install delete an only copy", async () => {
  const { project, source } = await setup("pulled-disabled");
  await succeed(project, "add", source, "zparent", ...LINK);
  const next = join(source, "..", "next");
  await makeSkill(next, "zparent", "from another source\n");
  const lock = JSON.parse(await lockFrom(next, ...LINK));
  lock.skills.zparent.disabled = true;
  await writeFile(join(project, "niksi-lock.json"), JSON.stringify(lock));
  await rename(join(source, "zparent"), join(source, "..", "moved"));

  expect(await succeed(project, "install")).toContain("this is the only copy");
  expect(existsSync(join(project, ".niksi", "skills", "zparent", "SKILL.md"))).toBe(true);
});

const HERE = Object.fromEntries(
  Object.entries(PULLED).filter(([command]) => command !== "install"),
);

test.each(Object.entries(HERE))(
  "%s tells a kept child from a nested skill that a pulled version ships",
  async (command, args) => {
    for (const drops of [false, true]) {
      const { project, source } = await setup(`ships-${command.replace(" ", "")}-${drops}`);
      const parent = join(source, "zparent");
      if (drops) await makeSkill(parent, "achild", "shipped\n");
      await succeed(project, "add", source, "zparent", ...LINK);
      const folder = join(project, ".niksi", "skills", "zparent");
      const child = join(folder, "achild");
      if (drops) await appendFile(join(folder, "SKILL.md"), "an edit\n");
      else await makeSkill(folder, "achild", MINE);

      if (drops) await rm(join(parent, "achild"), { recursive: true });
      else await makeSkill(parent, "achild", "shipped\n");
      await makeSkill(source, "zparent", "second version\n");
      await writeFile(join(project, "niksi-lock.json"), await lockFrom(source, ...LINK));
      if (command === "update" || command === "add") {
        await makeSkill(source, "zparent", "third version\n");
      }
      const result = await runCli(project, ...args.map((arg) => (arg === "SOURCE" ? source : arg)));

      if (drops) {
        expect(result.exitCode, result.stderr).toBe(0);
        expect(existsSync(child)).toBe(false);
      } else expect(await text(child)).toEndWith(MINE);
    }
  },
);

test.each(["remove", "disable"])(
  "%s keeps a folder that its source links into under another name",
  async (command) => {
    const { project, source } = await setup(`renamed-${command}`);
    await writeFile(join(source, "zparent", "guide.md"), MINE);
    await succeed(project, "add", source, "--all", ...LINK);
    const at = (name: string): string => join(project, ".niksi", "skills", name);
    await rename(join(at("achild"), "SKILL.md"), join(at("achild"), "notes.md"));
    await rm(join(source, "achild", "SKILL.md"));
    await symlink(join(at("achild"), "notes.md"), join(source, "achild", "SKILL.md"));
    await rm(join(source, "zparent", "guide.md"));
    await symlink(join(at("zparent"), "guide.md"), join(source, "zparent", "renamed.md"));

    await runCli(project, command, "--all", "-y");

    expect(await text(join(source, "achild"))).toContain("achild");
    expect(await readFile(join(source, "zparent", "renamed.md"), "utf8")).toBe(MINE);
  },
);

const UNREADABLE = {
  update: ["update", "--all", "-y"],
  "install -y": ["install", "-y"],
  install: ["install"],
};

test.skipIf(process.getuid?.() === 0).each(Object.entries(UNREADABLE))(
  "%s fails for a folder that it can't read, and writes the others",
  async (command, args) => {
    const { project, source } = await setup(`closed-${command.replace(" ", "")}`);
    await succeed(project, "add", source, "--all", ...LINK);
    const at = (name: string): string => join(project, ".niksi", "skills", name);
    const closed = join(at("zparent"), "docs");
    await mkdir(closed);
    if (command === "update") {
      for (const name of ["achild", "zparent"]) await makeSkill(source, name, "next version\n");
    } else await rm(at("achild"), { recursive: true });
    await chmod(closed, 0o000);

    const result = await runCli(project, ...args);
    await chmod(closed, 0o755);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("Failed (1)");
    expect(await text(at("achild"))).toEndWith(
      command === "update" ? "next version\n" : "# achild\n",
    );
    expect(await text(at("zparent"))).toEndWith("# zparent\n");
  },
);

test("a changed store entry does not pass a nested skill off as shipped", async () => {
  for (const [command, args] of Object.entries(HERE)) {
    if (command === "install -y") continue;
    const { project, source } = await setup(`store-${command}`);
    await succeed(project, "add", source, "zparent", ...LINK);
    const store = join(tmp, "niksi-home", "store");
    const cached = await Array.fromAsync(
      new Bun.Glob("**/SKILL.md").scan({ cwd: store, absolute: true }),
    );
    for (const file of cached.filter((path) => path.includes("zparent"))) {
      await makeSkill(join(file, ".."), "mine", "planted\n");
    }
    const child = join(project, ".niksi", "skills", "zparent", "mine");
    await makeSkill(join(child, ".."), "mine", MINE);
    await makeSkill(source, "zparent", `next version for ${command}\n`);

    await runCli(project, ...args.map((arg) => (arg === "SOURCE" ? source : arg)));

    expect(await text(child)).toEndWith(MINE);
  }
});

test.skipIf(process.getuid?.() === 0).each(["remove", "disable"])(
  "%s keeps a folder that it can't read, and goes on with the others",
  async (command) => {
    const { project, source } = await setup(`unreadable-${command}`);
    await succeed(project, "add", source, "--all", ...LINK);
    const at = (name: string): string => join(project, ".niksi", "skills", name);
    const closed = join(at("zparent"), "node_modules", "restricted");
    await mkdir(closed, { recursive: true });
    await chmod(closed, 0o000);

    const result = await runCli(project, command, "--all", "-y");
    await chmod(closed, 0o755);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("zparent: ");
    expect(existsSync(at("achild"))).toBe(false);
    expect(existsSync(join(at("zparent"), "SKILL.md"))).toBe(true);
    expect((await disabledIn(project))["zparent"]).toBe(false);
  },
);
