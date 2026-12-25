import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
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
  tagHead,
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
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-link-cli-test-")));
  process.env.HOME = tmp;
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  runCli = cliRunner(tmp);
  runTerminal = terminalRunner(tmp);
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const project = async (name: string, ...skills: string[]): Promise<string> => {
  const root = join(tmp, name);
  await mkdir(join(root, ".git"), { recursive: true });
  for (const skill of skills) await makeSkill(join(root, "skills"), skill);
  return root;
};

const readSkills = async (root: string): Promise<Record<string, Record<string, unknown>>> =>
  JSON.parse(await readFile(join(root, "niksi-lock.json"), "utf8")).skills;

const addLink = async (root: string, name: string): Promise<void> => {
  const result = await runCli(root, "add", `./skills/${name}`, "-p", "--agent", "claude", "--yes");
  expect(result.exitCode).toBe(0);
};

const isLink = async (path: string): Promise<boolean> =>
  (await lstat(path).catch(() => null))?.isSymbolicLink() ?? false;

test("add with flags writes a link, a canonical copy, and a lockfile entry", async () => {
  const root = await project("flags", "demo");

  const result = await runCli(root, "add", "./skills/demo", "-p", "--agent", "claude", "--yes");

  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toContain("Added 1 skill (project).");
  expect(await readlink(join(root, ".claude", "skills", "demo"))).toBe("../../.niksi/skills/demo");
  expect(await readFile(join(root, ".niksi", "skills", "demo", "SKILL.md"), "utf8")).toContain(
    "name: demo",
  );
  const { demo } = await readSkills(root);
  expect(demo).toEqual({
    source: "local:.",
    path: "skills/demo",
    root: "skills/demo",
    integrity: expect.stringMatching(/^sha256-/u),
    track: "auto",
    agents: ["claude"],
  });
});

test("a global add of a local directory names that directory in its fetch line", async () => {
  const root = await project("fetch-line", "demo");
  const dir = join(root, "skills", "demo");
  const ownHome = cliRunner(join(tmp, "fetch-line-home"));

  const result = await ownHome(root, "add", dir, "-g", "--agent", "claude", "--yes");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain(`Fetched 1 skill from ${dir}\n`);
  expect(result.stdout).not.toContain("from /\n");
});

test("list -g names the global install command for a missing skill", async () => {
  const root = await project("global-missing", "demo");
  const home = join(tmp, "global-missing-home");
  const ownHome = cliRunner(home);
  const added = await ownHome(
    root,
    "add",
    join(root, "skills", "demo"),
    "-g",
    "--agent",
    "claude",
    "--yes",
  );
  expect(added.exitCode).toBe(0);
  await rm(join(home, ".claude", "skills", "demo"), { recursive: true, force: true });

  const result = await ownHome(root, "list", "-g");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("Run `nik install -g`.");
});

test("list -p from the home directory names the project install command", async () => {
  const home = await project("project-home", "demo");
  const ownHome = cliRunner(home);
  // A project in the home directory cannot use ~/.claude/skills, the global skills directory.
  const added = await ownHome(
    home,
    "add",
    "./skills",
    "demo",
    "-p",
    "--copy",
    "--path",
    "out",
    "-y",
  );
  expect(added.exitCode).toBe(0);
  await rm(join(home, "out", "demo"), { recursive: true, force: true });

  const result = await ownHome(home, "list", "-p");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("Run `nik install -p`.");
});

const listedRow = async (root: string): Promise<Record<string, unknown>> => {
  const listed = await runCli(root, "list", "--json");
  expect(listed.exitCode).toBe(0);
  return JSON.parse(listed.stdout).skills[0];
};

test("both coordinates for one local skill record one source, path, and store entry", async () => {
  const root = await project("coordinates", "demo");
  await addLink(root, "demo");
  const bySkill = (await readSkills(root))["demo"];
  expect(await listedRow(root)).toMatchObject({
    name: "demo",
    source: "local:.",
    path: "skills/demo",
    root: "skills/demo",
  });
  expect((await runCli(root, "remove", "demo", "--yes")).exitCode).toBe(0);

  const result = await runCli(root, "add", "./skills", "demo", "-p", "--agent", "claude", "--yes");

  expect(result.exitCode).toBe(0);
  expect(bySkill).toMatchObject({ source: "local:.", path: "skills/demo", root: "skills/demo" });
  expect((await readSkills(root))["demo"]).toEqual({ ...bySkill, root: "skills" });
  expect(await listedRow(root)).toMatchObject({
    name: "demo",
    source: "local:.",
    path: "skills/demo",
    root: "skills",
  });
  const store = join(tmp, "niksi-home", "store");
  expect(existsSync(join(store, "local_._skills_demo"))).toBe(false);
  expect(existsSync(join(store, "local_._skills"))).toBe(false);
  expect((await readdir(join(store, "local_."))).some((entry) => entry.startsWith("demo@"))).toBe(
    true,
  );
});

test("an entry recorded under the typed directory keeps working", async () => {
  const root = await project("typed-directory", "legacy");
  await addLink(root, "legacy");
  const { legacy } = await readSkills(root);
  const recorded = {
    source: "local:./skills/legacy",
    path: "",
    integrity: legacy!["integrity"],
    track: "auto",
  };
  const lock = `${JSON.stringify({ lockfileVersion: 1, skills: { legacy: recorded } }, null, 2)}\n`;
  await writeFile(join(root, "niksi-lock.json"), lock);
  await rm(join(root, ".niksi"), { recursive: true });
  await rm(join(root, ".claude"), { recursive: true });

  const installed = await runCli(root, "install", "--agent", "claude", "--yes");
  expect(installed.exitCode).toBe(0);
  expect(await isLink(join(root, ".claude", "skills", "legacy"))).toBe(true);

  const added = await runCli(root, "add", "./skills", "legacy", "-p", "--agent", "claude", "--yes");
  expect(added.exitCode).toBe(0);
  expect(await readSkills(root)).toEqual({ legacy: recorded });

  const disabled = await runCli(root, "disable", "./skills", "--yes");
  expect(disabled.exitCode).toBe(0);
  expect(await readSkills(root)).toEqual({
    legacy: { ...recorded, agents: ["claude"], disabled: true },
  });
  expect(existsSync(join(root, ".claude", "skills", "legacy"))).toBe(false);
});

test("prompted add asks for the scope and the agents, then links", async () => {
  const root = await project("prompted", "demo");

  const result = await runTerminal(
    root,
    [
      { on: "Add where?", send: "\r" },
      { on: "Link to which agents?", send: "\r" },
      { on: "Add 1 skill?", send: "\r" },
    ],
    "add",
    "./skills/demo",
  );

  expect(result.exitCode).toBe(0);
  expect(await isLink(join(root, ".claude", "skills", "demo"))).toBe(true);
  expect(Object.keys(await readSkills(root))).toEqual(["demo"]);
});

const describedSkills = async (root: string, skills: Record<string, string>): Promise<void> => {
  for (const [name, description] of Object.entries(skills)) {
    await mkdir(join(root, "skills", name), { recursive: true });
    await writeFile(
      join(root, "skills", name, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`,
    );
  }
};

const INTERVIEWS = {
  alpha: "Sorts the inbox.",
  grilling: "Asks hard questions.",
  pairing: `${"Works through a plan in small steps. ".repeat(3)}Keeps a glossary.`,
  zulu: "Says goodbye.",
};

test.each([
  ["name", "grilling", "grilling"],
  ["the end of a long description", "glossary", "pairing"],
])(
  "typing in the add picker finds a skill by %s and adds only that one",
  async (_, typed, name) => {
    const root = await project(`search-${typed}`);
    await describedSkills(root, INTERVIEWS);

    const result = await runTerminal(
      root,
      [
        { on: "Select skills to add", send: `${typed} \r` },
        { on: "Add 1 skill?", send: "\r" },
      ],
      "add",
      "./skills",
      "-p",
      "--agent",
      "claude",
    );

    expect(result.exitCode).toBe(0);
    expect(Object.keys(await readSkills(root))).toEqual([name]);
  },
);

test("a paste in the add picker only searches, also with a space and a line break in it", async () => {
  const root = await project("search-paste");
  await describedSkills(root, { "code-review": "Reads a diff.", "code-search": "Finds code." });
  const args = ["add", "./skills", "-p", "--agent", "claude", "--yes"];
  const paste = "\u001B[200~code search\r\u001B[201~";

  const left = await runTerminal(
    root,
    [
      { on: "Select skills to add", send: paste },
      { on: "Search: code search", send: "\u0003" },
    ],
    ...args,
  );
  expect(left.exitCode).toBe(130);
  expect(left.stdout).toContain("0 of 2 match • 0 selected");
  expect(left.stdout).toContain("\u001B[?2004h");
  expect(left.stdout.lastIndexOf("\u001B[?2004l")).toBeGreaterThan(
    left.stdout.lastIndexOf("\u001B[?2004h"),
  );
  expect(existsSync(join(root, "niksi-lock.json"))).toBe(false);

  const added = await runTerminal(
    root,
    [
      { on: "Select skills to add", send: paste.replace(" ", "-") },
      { on: "Search: code-search", send: " \r" },
    ],
    ...args,
  );
  expect(added.exitCode).toBe(0);
  expect(Object.keys(await readSkills(root))).toEqual(["code-search"]);
});

test("add names a local directory in full, also when its name ends in .git", async () => {
  const root = await project("dot-git");
  await makeSkill(join(root, "tools.git"), "alpha");

  const added = await runCli(root, "add", "./tools.git", "-p", "--agent", "claude", "--yes");

  expect(added.exitCode).toBe(0);
  expect(added.stdout).toContain(`${join(root, "tools.git")}: 1 skill`);
});

test("Ctrl+A in the add picker leaves out a skill installed from another source", async () => {
  const root = await project("search-held");
  await describedSkills(root, INTERVIEWS);
  await makeSkill(join(root, "other"), "alpha");
  const held = await runCli(root, "add", "./other/alpha", "-p", "--agent", "claude", "--yes");
  expect(held.exitCode).toBe(0);

  const result = await runTerminal(
    root,
    [
      { on: "Select skills to add", send: "\u0001\r" },
      { on: "Add 3 skills?", send: "\r" },
    ],
    "add",
    "./skills",
    "-p",
    "--agent",
    "claude",
  );

  expect(result.exitCode).toBe(0);
  const skills = await readSkills(root);
  expect(Object.keys(skills)).toEqual(["alpha", "grilling", "pairing", "zulu"]);
  expect(skills["alpha"]).toMatchObject({ path: "other/alpha" });
});

test("Enter with nothing marked keeps the add picker open, and Ctrl+C exits 130", async () => {
  const root = await project("search-empty");
  await describedSkills(root, INTERVIEWS);

  const result = await runTerminal(
    root,
    [
      { on: "Select skills to add", send: "\r" },
      { on: "Select at least one skill.", send: "\u0003" },
    ],
    "add",
    "./skills",
    "-p",
    "--agent",
    "claude",
  );

  expect(result.exitCode).toBe(130);
  expect(existsSync(join(root, "niksi-lock.json"))).toBe(false);
});

// Codex detection also reads /etc/codex, which no environment variable redirects.
test.skipIf(existsSync("/etc/codex"))(
  "the agent picker opens without a no-agent warning when nothing is detected",
  async () => {
    const root = await project("prompted-undetected", "demo");
    const bin = join(tmp, "git-only-bin");
    await mkdir(bin, { recursive: true });
    await symlink(Bun.which("git")!, join(bin, "git"));
    const restorePath = captureEnv("PATH");
    process.env.PATH = bin;
    try {
      const result = await runTerminal(
        root,
        [
          { on: "Add where?", send: "\r" },
          { on: "Link to which agents?", send: "\r" },
          { on: "Add 1 skill?", send: "\r" },
        ],
        "add",
        "./skills/demo",
      );

      expect(result.exitCode).toBe(0);
      expect(result.stdout).not.toContain("No agent detected");
      expect(await isLink(join(root, ".claude", "skills", "demo"))).toBe(true);
      expect((await readSkills(root))["demo"]).toMatchObject({ agents: ["claude"] });
      expect(await listedRow(root)).toMatchObject({
        name: "demo",
        state: "installed",
        agents: ["claude"],
      });
    } finally {
      restorePath();
    }
  },
);

test("add --copy with an agent records the agents and no copyPath", async () => {
  const root = await project("agent-copy", "demo");

  const result = await runCli(
    root,
    "add",
    "./skills/demo",
    "--copy",
    "-p",
    "--agent",
    "claude",
    "--yes",
  );

  expect(result.exitCode).toBe(0);
  const target = join(root, ".claude", "skills", "demo");
  expect((await lstat(target)).isDirectory()).toBe(true);
  expect(await readFile(join(target, "SKILL.md"), "utf8")).toContain("name: demo");
  expect(existsSync(join(root, ".niksi", "skills", "demo"))).toBe(false);
  const { demo } = await readSkills(root);
  expect(demo).toMatchObject({ copy: true, agents: ["claude"] });
  expect(demo).not.toHaveProperty("copyPath");
});

test("add of a pinned @ref from a Git source records track pin", async () => {
  const root = await project("pinned");
  const repo = join(tmp, "pinned-source");
  await makeSkill(repo, "demo", "version one\n");
  await initRepo(repo);
  const first = await commitAll(repo, "version one");
  await tagHead(repo, "v1.0.0");
  await makeSkill(repo, "demo", "version two\n");
  await commitAll(repo, "version two");

  const result = await runCli(
    root,
    "add",
    `${pathToFileURL(repo).href}@v1.0.0`,
    "demo",
    "-p",
    "--agent",
    "claude",
    "--yes",
  );

  expect(result.exitCode).toBe(0);
  const { demo } = await readSkills(root);
  expect(demo).toMatchObject({
    source: pathToFileURL(repo).href,
    path: "demo",
    commit: first,
    track: "pin",
    pinnedAs: "v1.0.0",
  });
  expect(await readFile(join(root, ".claude", "skills", "demo", "SKILL.md"), "utf8")).toContain(
    "version one",
  );
});

test("add of a ref with slashes from a Git source installs that branch", async () => {
  const root = await project("slash-ref");
  const repo = join(tmp, "slash-ref-source.git");
  await makeSkill(repo, "demo", "version one\n");
  await initRepo(repo);
  await commitAll(repo, "version one");
  await $`git -C ${repo} switch -q -c feature/x`.quiet();
  await makeSkill(repo, "demo", "feature work\n");
  const feature = await commitAll(repo, "feature work");
  await $`git -C ${repo} switch -q main`.quiet();

  const result = await runCli(
    root,
    "add",
    `${pathToFileURL(repo).href}@feature/x`,
    "demo",
    "-p",
    "--agent",
    "claude",
    "--yes",
  );

  expect(result.exitCode).toBe(0);
  expect((await readSkills(root)).demo).toMatchObject({
    source: pathToFileURL(repo).href,
    commit: feature,
    branch: "feature/x",
  });
  expect(await readFile(join(root, ".claude", "skills", "demo", "SKILL.md"), "utf8")).toContain(
    "feature work",
  );
});

test("remove deletes the link, the canonical copy, and the entry, and nothing else", async () => {
  const root = await project("remove-one", "demo", "other");
  await addLink(root, "demo");
  await addLink(root, "other");
  await writeFile(join(root, ".claude", "skills", "notes.md"), "mine\n");

  const result = await runCli(root, "remove", "demo", "--yes");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("Removed 1 skill (project).");
  expect(existsSync(join(root, ".claude", "skills", "demo"))).toBe(false);
  expect(existsSync(join(root, ".niksi", "skills", "demo"))).toBe(false);
  expect(Object.keys(await readSkills(root))).toEqual(["other"]);
  expect(await isLink(join(root, ".claude", "skills", "other"))).toBe(true);
  expect(await readFile(join(root, ".claude", "skills", "notes.md"), "utf8")).toBe("mine\n");
});

test("remove --all deletes every link entry", async () => {
  const root = await project("remove-all", "demo", "other");
  await addLink(root, "demo");
  await addLink(root, "other");

  const result = await runCli(root, "remove", "--all", "--yes");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("Removed 2 skills (project).");
  expect(await readSkills(root)).toEqual({});
  for (const name of ["demo", "other"]) {
    expect(existsSync(join(root, ".claude", "skills", name))).toBe(false);
    expect(existsSync(join(root, ".niksi", "skills", name))).toBe(false);
  }
});

test("remove does not delete a link that niksi did not create", async () => {
  const root = await project("remove-unmanaged", "demo");
  await addLink(root, "demo");
  const link = join(root, ".claude", "skills", "demo");
  const elsewhere = join(root, "elsewhere");
  await makeSkill(root, "elsewhere");
  await rm(link);
  await symlink(elsewhere, link);

  const result = await runCli(root, "remove", "demo", "--yes");

  expect(result.exitCode).toBe(0);
  expect(await readlink(link)).toBe(elsewhere);
  expect(await readFile(join(elsewhere, "SKILL.md"), "utf8")).toContain("name: elsewhere");
  expect(await readSkills(root)).toEqual({});
});

test("add refuses a project whose .claude links to the global one and writes no skill or lockfile", async () => {
  const root = await project("linked-claude", "demo");
  const globalClaude = join(tmp, ".claude");
  await mkdir(join(globalClaude, "skills"), { recursive: true });
  await symlink(globalClaude, join(root, ".claude"));
  try {
    const result = await runCli(root, "add", "./skills/demo", "-p", "--agent", "claude", "--yes");

    expect(result.exitCode).toBe(1);
    expect(await readdir(join(globalClaude, "skills"))).toEqual([]);
    expect(existsSync(join(root, "niksi-lock.json"))).toBe(false);
    expect(existsSync(join(root, ".niksi", "skills", "demo"))).toBe(false);
    const listed = await runCli(root, "list", "--json");
    expect(listed.exitCode).toBe(0);
    expect(JSON.parse(listed.stdout).skills).toEqual([]);
  } finally {
    await rm(globalClaude, { recursive: true, force: true });
  }
});

test("install refuses to restore into a .claude that links to the global one", async () => {
  const root = await project("linked-restore", "demo");
  await addLink(root, "demo");
  const lock = await readFile(join(root, "niksi-lock.json"), "utf8");
  await rm(join(root, ".claude"), { recursive: true });
  await rm(join(root, ".niksi"), { recursive: true });
  const globalClaude = join(tmp, ".claude");
  await mkdir(join(globalClaude, "skills"), { recursive: true });
  await symlink(globalClaude, join(root, ".claude"));
  try {
    const result = await runCli(root, "install", "--yes");

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("through the symlink");
    expect(await readdir(join(globalClaude, "skills"))).toEqual([]);
    expect(existsSync(join(root, ".niksi", "skills", "demo"))).toBe(false);
    expect(await readFile(join(root, "niksi-lock.json"), "utf8")).toBe(lock);
    expect(await listedRow(root)).toMatchObject({ name: "demo", state: "missing" });
  } finally {
    await rm(globalClaude, { recursive: true, force: true });
  }
});

test("remove refuses the whole selection when a .claude links to the global one", async () => {
  const root = await project("linked-remove", "demo");
  await addLink(root, "demo");
  const lock = await readFile(join(root, "niksi-lock.json"), "utf8");
  await rm(join(root, ".claude"), { recursive: true });
  const globalClaude = join(tmp, ".claude");
  await mkdir(join(globalClaude, "skills"), { recursive: true });
  const globalLink = join(globalClaude, "skills", "demo");
  await symlink(join(root, ".niksi", "skills", "demo"), globalLink);
  await symlink(globalClaude, join(root, ".claude"));
  try {
    const result = await runCli(root, "remove", "demo", "--yes");

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("through the symlink");
    expect(await isLink(globalLink)).toBe(true);
    expect(existsSync(join(root, ".niksi", "skills", "demo", "SKILL.md"))).toBe(true);
    expect(await readFile(join(root, "niksi-lock.json"), "utf8")).toBe(lock);
    expect(await listedRow(root)).toMatchObject({ name: "demo", state: "installed" });
  } finally {
    await rm(globalClaude, { recursive: true, force: true });
  }
});

test("a refused skills directory prints its path with control characters escaped", async () => {
  const root = await project("escaped-refusal", "demo");
  const evil = join(tmp, "niksi-home", "store", "evil\u001B[2J");
  await mkdir(evil, { recursive: true });
  await mkdir(join(root, ".claude"), { recursive: true });
  await symlink(evil, join(root, ".claude", "skills"));

  const result = await runCli(root, "add", "./skills/demo", "-p", "--agent", "claude", "--yes");

  expect(result.exitCode).toBe(1);
  expect(result.stderr).not.toContain("\u001B[2J");
  expect(result.stderr).toContain("evil^[[2J");
  expect(await readdir(evil)).toEqual([]);
});

test("list --json reports link and agent-copy entries, installed, modified, and missing", async () => {
  const names = ["linked", "kept", "unlinked", "dangling", "retargeted"];
  const root = await project("list", "copied", ...names);
  for (const name of names) await addLink(root, name);
  const copied = await runCli(
    root,
    "add",
    "./skills/copied",
    "--copy",
    "-p",
    "--agent",
    "claude",
    "--yes",
  );
  expect(copied.exitCode).toBe(0);
  await writeFile(join(root, ".niksi", "skills", "linked", "SKILL.md"), "edited\n");
  await rm(join(root, ".claude", "skills", "copied"), { recursive: true });
  await writeFile(join(root, ".niksi", "skills", "unlinked", "SKILL.md"), "edited\n");
  await rm(join(root, ".claude", "skills", "unlinked"));
  await rm(join(root, ".niksi", "skills", "dangling"), { recursive: true });
  const retargeted = join(root, ".claude", "skills", "retargeted");
  await rm(retargeted);
  await symlink("../../.niksi/skills/missing", retargeted);

  const human = await runCli(root, "list");
  expect(human.exitCode).toBe(0);
  expect(human.stdout).toContain("4 missing: copied, dangling, retargeted, unlinked");
  const json = await runCli(root, "list", "--json");

  expect(json.exitCode).toBe(0);
  expect(json.stderr).toBe("");
  const listed = JSON.parse(json.stdout);
  expect(listed).toMatchObject({ scope: "project", lockfile: join(root, "niksi-lock.json") });
  const [copiedRow, danglingRow, keptRow, linkedRow, retargetedRow, unlinkedRow] = listed.skills;
  expect(linkedRow).toEqual({
    name: "linked",
    source: "local:.",
    path: "skills/linked",
    root: "skills/linked",
    integrity: expect.stringMatching(/^sha256-/u),
    track: "auto",
    state: "modified",
    modified: true,
    agents: ["claude"],
    links: [join(root, ".claude", "skills", "linked")],
  });
  expect(copiedRow).toEqual({
    name: "copied",
    source: "local:.",
    path: "skills/copied",
    root: "skills/copied",
    integrity: expect.stringMatching(/^sha256-/u),
    track: "auto",
    copy: true,
    agents: [],
    state: "missing",
    modified: false,
    links: [],
  });
  expect(keptRow).toMatchObject({ name: "kept", state: "installed", modified: false });
  expect(unlinkedRow).toMatchObject({ name: "unlinked", state: "missing", modified: true });
  expect(danglingRow).toMatchObject({ name: "dangling", state: "missing", agents: [], links: [] });
  expect(retargetedRow).toMatchObject({
    name: "retargeted",
    state: "missing",
    modified: false,
    agents: [],
    links: [],
  });
});

test("add --all installs the skills in skills/ and in plugins/*/skills/ together", async () => {
  const root = await project("plugin-layout");
  await makeSkill(join(root, "collection", "skills"), "demo");
  await makeSkill(join(root, "collection", "plugins", "tool", "skills"), "helper");

  const added = await runCli(root, "add", "./collection", "--all", "-p", "--agent", "claude", "-y");

  expect(added.exitCode).toBe(0);
  expect(added.stdout).toContain("Added 2 skills (project).");
  const skills = await readSkills(root);
  expect(Object.keys(skills).toSorted()).toEqual(["demo", "helper"]);
  expect(skills["demo"]).toMatchObject({ path: "collection/skills/demo" });
  expect(skills["helper"]).toMatchObject({ path: "collection/plugins/tool/skills/helper" });
  expect(existsSync(join(root, ".claude", "skills", "helper", "SKILL.md"))).toBe(true);
  const listed = await runCli(root, "list", "--json");
  expect(listed.exitCode).toBe(0);
  expect(JSON.parse(listed.stdout).skills).toEqual([
    expect.objectContaining({ name: "demo", path: "collection/skills/demo", state: "installed" }),
    expect.objectContaining({
      name: "helper",
      path: "collection/plugins/tool/skills/helper",
      state: "installed",
    }),
  ]);
});

let pluginCopy: Promise<string> | undefined;

// A Git source with skills/demo, skills/other, and a plugin copy of demo with other files.
const pluginCopySource = (): Promise<string> =>
  (pluginCopy ??= (async () => {
    const repo = join(tmp, "plugin-copy-source");
    await makeSkill(join(repo, "skills"), "demo", "from skills\n");
    await makeSkill(join(repo, "skills"), "other");
    await makeSkill(join(repo, "plugins", "tool", "skills"), "demo", "from plugin\n");
    await initRepo(repo);
    await commitAll(repo, "skills and a plugin copy");
    return pathToFileURL(repo).href;
  })());

const addFlags = ["-p", "--agent", "claude", "-y"];

const listedSkills = async (root: string): Promise<unknown[]> => {
  const listed = await runCli(root, "list", "--json");
  expect(listed.exitCode).toBe(0);
  return JSON.parse(listed.stdout).skills;
};

test("add --all takes skills/<name> over its plugin copy", async () => {
  const root = await project("plugin-copy");
  const source = await pluginCopySource();

  const all = await runCli(root, "add", source, "--all", ...addFlags);

  expect(all.exitCode).toBe(0);
  expect(await readSkills(root)).toEqual({
    demo: expect.objectContaining({ source, path: "skills/demo" }),
    other: expect.objectContaining({ source, path: "skills/other" }),
  });
  expect(await readFile(join(root, ".claude", "skills", "demo", "SKILL.md"), "utf8")).toContain(
    "from skills",
  );
  expect(await listedRow(root)).toMatchObject({
    name: "demo",
    path: "skills/demo",
    state: "installed",
  });
});

test.each([
  ["its path", ["plugins/tool/skills/demo"]],
  ["its path with ./", ["./plugins/tool/skills/demo"]],
  ["its path with a trailing slash", ["plugins/tool/skills/demo/"]],
  ["its path twice", ["plugins/tool/skills/demo", "./plugins/tool/skills/demo"]],
])("the plugin copy of a skills/ skill installs by %s", async (label, selectors) => {
  const root = await project(`plugin-copy-by-${label.replaceAll(/\W+/gu, "-")}`);
  const source = await pluginCopySource();

  const added = await runCli(root, "add", source, ...selectors, ...addFlags);

  expect(added.exitCode).toBe(0);
  expect(await readSkills(root)).toEqual({
    demo: expect.objectContaining({ source, path: "plugins/tool/skills/demo" }),
  });
  expect(await readFile(join(root, ".claude", "skills", "demo", "SKILL.md"), "utf8")).toContain(
    "from plugin",
  );
  expect(await listedRow(root)).toMatchObject({
    name: "demo",
    path: "plugins/tool/skills/demo",
    state: "installed",
  });
});

test.each([
  ["plugins/tool/skills/demo", "other"],
  ["./plugins/tool/skills/demo", "other"],
  ["plugins/tool/skills/demo/", "other"],
])("add refuses the plugin copy %s beside %s", async (copy, name) => {
  const root = await project(`plugin-copy-with-${copy.replaceAll(/\W+/gu, "-")}`);
  const source = await pluginCopySource();

  const added = await runCli(root, "add", source, copy, name, ...addFlags);

  expect(added.exitCode).toBe(1);
  expect(existsSync(join(root, "niksi-lock.json"))).toBe(false);
  expect(existsSync(join(root, ".claude", "skills", "demo"))).toBe(false);
  expect(existsSync(join(root, ".claude", "skills", "other"))).toBe(false);
  expect(await listedSkills(root)).toEqual([]);
});

test.each([
  ["the source", "plugins/tool/skills/folder"],
  ["the project", "collection/plugins/tool/skills/folder"],
])(
  "a local plugin copy in another directory installs by its path from %s",
  async (frame, selector) => {
    const root = await project(`local-plugin-copy-${frame.replaceAll(" ", "-")}`);
    await makeSkill(join(root, "collection", "skills"), "demo", "from skills\n");
    const folder = join(root, "collection", "plugins", "tool", "skills", "folder");
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, "SKILL.md"),
      "---\nname: demo\ndescription: test\n---\nfrom plugin\n",
    );

    const added = await runCli(root, "add", "./collection", selector, ...addFlags);

    expect(added.exitCode).toBe(0);
    expect(await readSkills(root)).toEqual({
      demo: expect.objectContaining({
        source: "local:.",
        path: "collection/plugins/tool/skills/folder",
      }),
    });
    expect(await readFile(join(root, ".claude", "skills", "demo", "SKILL.md"), "utf8")).toContain(
      "from plugin",
    );
    expect(await listedRow(root)).toMatchObject({
      name: "demo",
      path: "collection/plugins/tool/skills/folder",
      state: "installed",
    });
  },
);

test("add refuses a same-name skill from another path of the recorded Git source", async () => {
  const root = await project("same-repo-collision");
  const repo = join(tmp, "collision-source");
  await makeSkill(join(repo, "plugins", "a", "skills"), "demo", "from a\n");
  await makeSkill(join(repo, "plugins", "b", "skills"), "demo", "from b\n");
  await initRepo(repo);
  await commitAll(repo, "two demos");
  const source = pathToFileURL(repo).href;
  const add = (path: string) => runCli(root, "add", source, path, "-p", "--agent", "claude", "-y");

  expect((await add("plugins/a/skills/demo")).exitCode).toBe(0);
  const refused = await add("plugins/b/skills/demo");

  expect(refused.exitCode).toBe(1);
  expect((await readSkills(root))["demo"]).toMatchObject({ source, path: "plugins/a/skills/demo" });
  expect(await readFile(join(root, ".claude", "skills", "demo", "SKILL.md"), "utf8")).toContain(
    "from a",
  );
  expect(await listedRow(root)).toMatchObject({
    name: "demo",
    source,
    path: "plugins/a/skills/demo",
    state: "installed",
  });
});

test("add takes an SCP address with no owner", async () => {
  const root = await project("scp-no-owner");
  const host = join(tmp, "ssh-host");
  await makeSkill(join(host, "repo.git", "skills"), "demo");
  await initRepo(join(host, "repo.git"));
  await commitAll(join(host, "repo.git"), "init");
  const ssh = join(tmp, "bin", "ssh-host");
  await mkdir(join(tmp, "bin"), { recursive: true });
  // Runs the remote command on this machine, from the directory that stands in for the host.
  await writeFile(ssh, `#!/bin/sh\nfor last; do :; done\ncd '${host}' && exec sh -c "$last"\n`);
  await chmod(ssh, 0o755);
  const source = "git@niksi-test.invalid:repo.git";

  const restore = captureEnv("GIT_SSH_COMMAND");
  process.env.GIT_SSH_COMMAND = ssh;
  try {
    const added = await runCli(root, "add", source, "demo", "-p", "--agent", "claude", "-y");
    expect(added.exitCode).toBe(0);
  } finally {
    restore();
  }

  expect((await readSkills(root))["demo"]).toMatchObject({ source, path: "skills/demo" });
  expect(existsSync(join(root, ".claude", "skills", "demo", "SKILL.md"))).toBe(true);
  expect(await listedRow(root)).toMatchObject({ name: "demo", source, state: "installed" });
});

test("add from a cached source follows a default branch renamed upstream", async () => {
  const root = await project("renamed-default");
  const repo = join(tmp, "renamed-source");
  await makeSkill(join(repo, "skills"), "alpha");
  await makeSkill(join(repo, "skills"), "beta");
  await initRepo(repo);
  await commitAll(repo, "two skills");
  const source = pathToFileURL(repo).href;
  const add = (name: string) => runCli(root, "add", source, name, "-p", "--agent", "claude", "-y");
  expect((await add("alpha")).exitCode).toBe(0);
  await $`git -C ${repo} branch -m main trunk`.quiet();

  expect((await add("beta")).exitCode).toBe(0);

  expect((await readSkills(root))["beta"]).toMatchObject({ source, branch: "trunk" });
  expect(existsSync(join(root, ".claude", "skills", "beta", "SKILL.md"))).toBe(true);
  const listed = await runCli(root, "list", "--json");
  expect(listed.exitCode).toBe(0);
  expect(JSON.parse(listed.stdout).skills).toEqual([
    expect.objectContaining({ name: "alpha", state: "installed" }),
    expect.objectContaining({ name: "beta", state: "installed" }),
  ]);
});

const rawSkillUrl = (ref: string): string =>
  `https://raw.githubusercontent.com/o/raw-skills/${ref}/skills/demo/SKILL.md`;

test("add of a raw GitHub URL installs the branch or tag that its full ref names", async () => {
  const forge = "https://github.com/o/raw-skills";
  const repo = join(tmp, "raw-skills");
  await makeSkill(join(repo, "skills"), "demo", "Tagged.\n");
  await initRepo(repo);
  const tagged = await commitAll(repo, "tagged");
  await tagHead(repo, "v1.0.0");
  await makeSkill(join(repo, "skills"), "demo", "Head of main.\n");
  const head = await commitAll(repo, "head");
  const restore = captureEnv("GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0");
  process.env.GIT_CONFIG_COUNT = "1";
  process.env.GIT_CONFIG_KEY_0 = `url.${pathToFileURL(repo).href}.insteadOf`;
  process.env.GIT_CONFIG_VALUE_0 = forge;
  try {
    for (const [ref, commit, body, recorded] of [
      ["refs/heads/main", head, "Head of main.", { branch: "main" }],
      ["refs/tags/v1.0.0", tagged, "Tagged.", { pinnedAs: "v1.0.0" }],
    ] as const) {
      const root = await project(`raw-${ref.replaceAll("/", "-")}`);
      const added = await runCli(root, "add", rawSkillUrl(ref), "-p", "--agent", "claude", "-y");
      expect(added.exitCode).toBe(0);
      expect((await readSkills(root))["demo"]).toMatchObject({
        source: forge,
        path: "skills/demo",
        commit,
        track: "pin",
        ...recorded,
      });
      const linked = join(root, ".claude", "skills", "demo", "SKILL.md");
      expect(await readFile(linked, "utf8")).toContain(body);
      expect(await listedRow(root)).toMatchObject({
        name: "demo",
        source: forge,
        state: "installed",
      });
    }
  } finally {
    restore();
  }
});

test("a branch in a forge URL and after @ shows on the fetch line and in the recap", async () => {
  const forge = "https://github.com/o/branch-label";
  const repo = join(tmp, "branch-label");
  await makeSkill(join(repo, "skills"), "demo");
  await initRepo(repo);
  await commitAll(repo, "init");
  await $`git -C ${repo} branch feature/x`.quiet();
  const restore = captureEnv("GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0");
  process.env.GIT_CONFIG_COUNT = "1";
  process.env.GIT_CONFIG_KEY_0 = `url.${pathToFileURL(repo).href}.insteadOf`;
  process.env.GIT_CONFIG_VALUE_0 = forge;
  try {
    for (const [name, coordinate] of [
      ["branch-label-url", `${forge}/tree/feature/x`],
      ["branch-label-at", "o/branch-label@feature/x"],
    ] as const) {
      const root = await project(name);
      const added = await runCli(root, "add", coordinate, "demo", "-p", "--agent", "claude", "-y");
      expect(added.exitCode).toBe(0);
      expect(added.stdout).toContain("o/branch-label @ feature/x: 1 skill");
      expect(added.stdout).toContain("Added @ feature/x: demo");
      expect((await readSkills(root))["demo"]).toMatchObject({ branch: "feature/x", track: "pin" });
      expect(await listedRow(root)).toMatchObject({ name: "demo", state: "installed" });
    }
  } finally {
    restore();
  }
});

test("add of owner/repo/<path> that discovery skips installs that skill rooted at the path", async () => {
  const forge = "https://github.com/o/hidden-skills";
  const repo = join(tmp, "hidden-skills");
  await makeSkill(join(repo, "cursor-plugin", "skills"), "x");
  await makeSkill(join(repo, "plugin", "skills"), "x");
  await makeSkill(join(repo, ".claude", "skills"), "x", "Hidden copy.\n");
  await initRepo(repo);
  await commitAll(repo, "init");
  const shorthand = await project("hidden-shorthand");
  const forgeProject = await project("hidden-forge");
  const restore = captureEnv("GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0");
  process.env.GIT_CONFIG_COUNT = "1";
  process.env.GIT_CONFIG_KEY_0 = `url.${pathToFileURL(repo).href}.insteadOf`;
  process.env.GIT_CONFIG_VALUE_0 = forge;
  try {
    const flags = ["-p", "--agent", "claude", "--yes"];
    const added = await runCli(shorthand, "add", "o/hidden-skills/.claude/skills/x", ...flags);
    expect(added.exitCode).toBe(0);
    const { x } = await readSkills(shorthand);
    expect(x).toMatchObject({
      source: forge,
      path: ".claude/skills/x",
      root: ".claude/skills/x",
      track: "auto",
    });
    const linked = join(shorthand, ".claude", "skills", "x", "SKILL.md");
    expect(await readFile(linked, "utf8")).toContain("Hidden copy.");
    const listed = await runCli(shorthand, "list", "--json");
    expect(listed.exitCode).toBe(0);
    expect(JSON.parse(listed.stdout).skills).toEqual([
      expect.objectContaining({ name: "x", path: ".claude/skills/x", root: ".claude/skills/x" }),
    ]);

    const viaForge = await runCli(
      forgeProject,
      "add",
      `${forge}/tree/main/.claude/skills/x`,
      ...flags,
    );
    expect(viaForge.exitCode).toBe(0);
    expect((await readSkills(forgeProject)).x).toEqual(x!);

    await rm(join(shorthand, ".claude", "skills", "x"));
    const installed = await runCli(shorthand, "install");
    expect(installed.exitCode).toBe(0);
    expect(await readFile(linked, "utf8")).toContain("Hidden copy.");

    await makeSkill(join(repo, ".claude", "skills"), "x", "Hidden copy, version two.\n");
    const upstream = await commitAll(repo, "version two");
    const updated = await runCli(shorthand, "update", "--all", "--yes");
    expect(updated.exitCode).toBe(0);
    expect((await readSkills(shorthand)).x).toMatchObject({
      commit: upstream,
      path: ".claude/skills/x",
      root: ".claude/skills/x",
    });
    expect(await readFile(linked, "utf8")).toContain("version two");
  } finally {
    restore();
  }
});

const freshSource = async (name: string): Promise<{ repo: string; commit: string }> => {
  const repo = join(tmp, name);
  await makeSkill(repo, "demo", "version one\n");
  await initRepo(repo);
  const commit = await commitAll(repo, "version one", Math.floor(Date.now() / 1000) - 86_400);
  await tagHead(repo, "v2.0.0");
  return { repo, commit };
};

const expectInstalledRelease = async (root: string, commit: string): Promise<void> => {
  expect(await readFile(join(root, ".niksi", "skills", "demo", "SKILL.md"), "utf8")).toContain(
    "version one",
  );
  expect(await readlink(join(root, ".claude", "skills", "demo"))).toBe("../../.niksi/skills/demo");
  const { demo } = await readSkills(root);
  expect(demo).toMatchObject({ commit });
  expect(await listedRow(root)).toMatchObject({
    ...demo,
    name: "demo",
    modified: false,
    agents: ["claude"],
  });
};

test("add installs a release inside the cooldown and notes its age, with no warning mark", async () => {
  const root = await project("cooldown-add");
  const { repo, commit } = await freshSource("cooldown-add-source");

  const result = await runCli(
    root,
    "add",
    pathToFileURL(repo).href,
    "-p",
    "--agent",
    "claude",
    "--yes",
  );

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("●  v2.0.0 is 1 day old, inside the 3-day cooldown.");
  expect(result.stdout + result.stderr).not.toContain("▲");
  expect(result.stdout).not.toContain("Review files");
  expect((await readSkills(root)).demo).toMatchObject({ commit, track: "auto", tag: "v2.0.0" });
  await expectInstalledRelease(root, commit);
});

test("add warns with the cooldown from niksi.json, and --min-release-age overrides it", async () => {
  const { repo, commit } = await freshSource("project-cooldown-source");
  const add = async (name: string, ...flags: string[]) => {
    const root = await project(name);
    await writeFile(join(root, "niksi.json"), '{"minimumReleaseAge":5}\n');
    const result = await runCli(
      root,
      "add",
      pathToFileURL(repo).href,
      "-p",
      "--agent",
      "claude",
      "--yes",
      ...flags,
    );
    return { root, result };
  };
  const expectInstalled = async (root: string): Promise<void> => {
    const link = join(root, ".claude", "skills", "demo");
    expect(await isLink(link)).toBe(true);
    expect(await readFile(join(link, "SKILL.md"), "utf8")).toContain("version one");
    const { demo } = await readSkills(root);
    expect(demo).toMatchObject({ commit, track: "auto", tag: "v2.0.0", agents: ["claude"] });
    expect(await listedRow(root)).toMatchObject({ ...demo, name: "demo", links: [link] });
  };

  const longer = await add("project-cooldown");
  const off = await add("project-cooldown-off", "--min-release-age", "0");

  expect(longer.result.exitCode).toBe(0);
  expect(longer.result.stdout).toContain("v2.0.0 is 1 day old, inside the 5-day cooldown.");
  await expectInstalled(longer.root);
  expect(off.result.exitCode).toBe(0);
  expect(off.result.stdout).not.toContain("day cooldown");
  await expectInstalled(off.root);
});

test("an invalid niksi.json stops add in project scope, and global scope ignores it", async () => {
  const { repo } = await freshSource("invalid-project-config-source");
  const root = await project("invalid-project-config");
  await writeFile(join(root, "niksi.json"), '{"policy":{"source":{}}}\n');
  const add = (scope: string) =>
    runCli(root, "add", pathToFileURL(repo).href, scope, "--agent", "claude", "--yes");

  const projectRun = await add("-p");
  expect(projectRun.exitCode).toBe(2);
  expect(projectRun.stderr).toContain(`${join(root, "niksi.json")}: unknown key policy.source`);
  expect(existsSync(join(root, "niksi-lock.json"))).toBe(false);

  const globalRun = await add("-g");
  expect(globalRun.exitCode).toBe(0);
  expect(globalRun.stdout).toContain("v2.0.0 is 1 day old, inside the 3-day cooldown.");
});

test("add does not warn with --min-release-age 0 or an explicit ref", async () => {
  const { repo, commit } = await freshSource("quiet-release-source");
  const offRoot = await project("cooldown-off");
  const pinnedRoot = await project("cooldown-ref");
  const off = await runCli(
    offRoot,
    "add",
    pathToFileURL(repo).href,
    "-p",
    "--agent",
    "claude",
    "--yes",
    "--min-release-age",
    "0",
  );
  const pinned = await runCli(
    pinnedRoot,
    "add",
    `${pathToFileURL(repo).href}@v2.0.0`,
    "-p",
    "--agent",
    "claude",
    "--yes",
  );

  for (const result of [off, pinned]) {
    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain("day cooldown");
  }
  for (const root of [offRoot, pinnedRoot]) await expectInstalledRelease(root, commit);
});

const COOLDOWN_LINE = "v2.0.0 is 1 day old, inside the 3-day cooldown.";
const COLLISION_LINE =
  "shadowed is also at ~/.claude/skills. Claude Code loads that one and ignores this install.";

const occurrences = (text: string, needle: string): number => text.split(needle).length - 1;

test("the collision warning and the cooldown line sit directly above the write confirmation", async () => {
  const repo = join(tmp, "facts-source");
  await makeSkill(repo, "shadowed", "version one\n");
  await initRepo(repo);
  await commitAll(repo, "version one", Math.floor(Date.now() / 1000) - 86_400);
  await tagHead(repo, "v2.0.0");
  const other = join(tmp, ".claude", "skills", "shadowed");
  await mkdir(other, { recursive: true });
  try {
    const coordinate = pathToFileURL(repo).href;
    const flags = ["-p", "--agent", "claude"];
    const preview = await runCli(await project("facts-preview"), "add", coordinate, ...flags);
    const prompted = await runTerminal(
      await project("facts-terminal"),
      [{ on: "Add 1 skill?", send: "\r" }],
      "add",
      coordinate,
      ...flags,
    );

    expect(preview.exitCode).toBe(2);
    expect(preview.stderr).not.toContain("is also at");
    const lines = preview.stdout.split("\n");
    const plan = lines.findIndex((line) => line.includes("1 skill to .claude/skills"));
    const collision = lines.findIndex((line) => line.includes(COLLISION_LINE));
    const review = lines.findIndex((line) => line.includes("shadowed: no findings"));
    expect(lines[plan + 1]).toContain(COOLDOWN_LINE);
    expect(occurrences(preview.stdout, COOLDOWN_LINE)).toBe(1);
    expect(review).toBeLessThan(collision);
    expect(collision).toBeLessThan(plan);

    expect(prompted.exitCode).toBe(0);
    const output = prompted.stdout;
    expect(occurrences(output, COOLDOWN_LINE)).toBe(1);
    // A terminal wraps the collision warning inside the gutter.
    const wrapped = output.indexOf("shadowed is also at ~/.claude/skills.");
    expect(output.indexOf("shadowed: no findings")).toBeLessThan(wrapped);
    expect(wrapped).toBeLessThan(output.indexOf("1 skill to .claude/skills"));
    const between = output.slice(
      output.indexOf(COOLDOWN_LINE) + COOLDOWN_LINE.length,
      output.indexOf("Add 1 skill?"),
    );
    expect(Bun.stripANSI(between).replace(/[\s│◆◇]/gu, "")).toBe("");
  } finally {
    await rm(other, { recursive: true, force: true });
  }
});

test("add asks about a local source outside the project before it picks agents", async () => {
  const source = join(tmp, "outside-source");
  await makeSkill(source, "faraway");

  const preview = await runCli(await project("outside-preview"), "add", source, "-p");
  const root = await project("outside-terminal");
  const prompted = await runTerminal(
    root,
    [
      { on: "Add where?", send: "\r" },
      { on: "Record it anyway?", send: "y" },
      { on: "Link to which agents?", send: "\r" },
      { on: "Add 1 skill?", send: "\r" },
    ],
    "add",
    join(source, "faraway"),
  );

  expect(preview.exitCode).toBe(2);
  expect(preview.stderr).toContain("is outside this project");
  expect(preview.stdout).not.toContain("Linking to");
  expect(prompted.exitCode).toBe(0);
  expect(prompted.stdout.indexOf("Record it anyway?")).toBeLessThan(
    prompted.stdout.indexOf("Link to which agents?"),
  );
  expect(Object.keys(await readSkills(root))).toEqual(["faraway"]);
}, 20_000);

const clonedRepos = (): Promise<string[]> =>
  readdir(join(tmp, ".cache", "niksi", "repos")).catch(() => []);

test("add exits 1 before it fetches a source that niksi.json does not allow", async () => {
  const { repo } = await freshSource("policy-denied-add-source");
  const root = await project("policy-denied-add");
  await writeFile(join(root, "niksi.json"), '{"policy":{"sources":{"github":["osrim"]}}}\n');
  const clonedBefore = await clonedRepos();

  const denied = await runCli(
    root,
    "add",
    pathToFileURL(repo).href,
    "-p",
    "--agent",
    "claude",
    "--yes",
  );

  expect(denied.exitCode).toBe(1);
  expect(existsSync(join(root, "niksi-lock.json"))).toBe(false);
  expect(existsSync(join(root, ".niksi"))).toBe(false);
  expect(await clonedRepos()).toEqual(clonedBefore);
});

test("add writes a skill from a source that niksi.json allows", async () => {
  const { repo, commit } = await freshSource("policy-allowed-add-source");
  const root = await project("policy-allowed-add");
  const source = pathToFileURL(repo).href;
  await writeFile(
    join(root, "niksi.json"),
    JSON.stringify({ policy: { sources: { git: [source] } } }),
  );

  const result = await runCli(root, "add", source, "-p", "--agent", "claude", "--yes");

  expect(result.exitCode).toBe(0);
  expect((await readSkills(root)).demo).toMatchObject({ source, commit });
  expect(await readFile(join(root, ".claude", "skills", "demo", "SKILL.md"), "utf8")).toContain(
    "version one",
  );
});

const helperSource = async (
  path: string,
  body: string,
  ...otherSkills: string[]
): Promise<{ source: string; commit: string }> => {
  const repo = join(tmp, path);
  await makeSkill(repo, "helper", body);
  for (const name of otherSkills) await makeSkill(repo, name);
  await initRepo(repo);
  return { source: pathToFileURL(repo).href, commit: await commitAll(repo, body) };
};

test("add installs from the allowed source after a lookalike source was fetched", async () => {
  const trusted = await helperSource("src/acme/tools-skills", "trusted helper\n");
  const lookalike = await helperSource("src/acme/tools/skills", "lookalike helper\n", "other");
  const root = await project("lookalike-source-add");
  await writeFile(
    join(root, "niksi.json"),
    JSON.stringify({ policy: { sources: { git: [trusted.source] } } }),
  );
  const global = await runCli(
    tmp,
    "add",
    lookalike.source,
    "other",
    "-g",
    "--agent",
    "claude",
    "--yes",
  );
  expect(global.exitCode).toBe(0);

  const result = await runCli(
    root,
    "add",
    trusted.source,
    "helper",
    "-p",
    "--agent",
    "claude",
    "--yes",
  );

  expect(result.exitCode).toBe(0);
  expect((await readSkills(root)).helper).toMatchObject({
    source: trusted.source,
    commit: trusted.commit,
  });
  expect(await readFile(join(root, ".claude", "skills", "helper", "SKILL.md"), "utf8")).toContain(
    "trusted helper",
  );
  expect(await listedRow(root)).toMatchObject({
    name: "helper",
    source: trusted.source,
    commit: trusted.commit,
  });
});

const warnSource = async (name: string): Promise<string> => {
  const repo = join(tmp, name);
  await makeSkill(repo, "scripted");
  await writeFile(join(repo, "scripted", "run.sh"), "echo hi\n", { mode: 0o755 });
  await initRepo(repo);
  await commitAll(repo, "scripted");
  return pathToFileURL(repo).href;
};

test("with denyWarn, add --yes refuses a skill with a warn finding and exits 3", async () => {
  const source = await warnSource("deny-warn-add-source");
  const add = async (name: string, config: string) => {
    const root = await project(name);
    await writeFile(join(root, "niksi.json"), config);
    return { root, result: await runCli(root, "add", source, "-p", "--agent", "claude", "--yes") };
  };

  const denied = await add("deny-warn-add", '{"policy":{"denyWarn":true}}');
  const allowed = await add("deny-warn-off-add", '{"policy":{"denyWarn":false}}');

  expect(denied.result.exitCode).toBe(3);
  expect(existsSync(join(denied.root, "niksi-lock.json"))).toBe(false);
  expect(await isLink(join(denied.root, ".claude", "skills", "scripted"))).toBe(false);
  expect(allowed.result.exitCode).toBe(0);
  expect(Object.keys(await readSkills(allowed.root))).toEqual(["scripted"]);
  expect(existsSync(join(allowed.root, ".claude", "skills", "scripted", "run.sh"))).toBe(true);
});
