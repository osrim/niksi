import { afterAll, beforeAll, expect, test } from "bun:test";
import { lstat, mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { tmpdir } from "node:os";
import { integrityOf } from "../skill/integrity.ts";
import type { SkillFile } from "../skill/files.ts";
import { skillsDir, type AgentId } from "./agents.ts";
import { canonicalPath, copySkill, linkSkill, skillPath, writeCanonical } from "./link.ts";
import { pathCopyTarget } from "./path-copy.ts";
import { emptyLock, type LockEntry } from "./lockfile.ts";
import {
  addDestination,
  holdsOwnSource,
  installDestination,
  installedPath,
  installedPaths,
  lackingAgents,
  modifiedSkills,
  locationOf,
  onlyCopies,
  removeInstalledSkill,
  shortfallOf,
  updateDestination,
  type InstalledSkill,
} from "./destination.ts";
import { captureEnv } from "../../test-env.ts";

let tmp: string;

const restoreEnv = captureEnv("HOME", "NIKSI_HOME", "CLAUDE_HOME", "XDG_CONFIG_HOME", "PATH");

const files: SkillFile[] = [
  { path: "SKILL.md", content: Buffer.from("hello\n"), mode: "100644" },
  { path: "scripts/run.sh", content: Buffer.from("echo hi\n"), mode: "100755" },
];
const integrity = integrityOf(files);
const source = "https://github.com/o/r";

const entry = (name: string, agents?: AgentId[]): LockEntry & { name: string } => ({
  name,
  source,
  path: "",
  integrity,
  track: "auto",
  ...(agents ? { copy: true, agents } : {}),
});

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "niksi-placement-test-"));
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  process.env.CLAUDE_HOME = join(tmp, "claude-home");
  process.env.XDG_CONFIG_HOME = join(tmp, "xdg-config");
  process.env.HOME = tmp;
  process.env.PATH = join(tmp, "empty-bin");
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const linkInto = async (name: string, ...agents: AgentId[]): Promise<void> => {
  await writeCanonical(name, files, "global");
  for (const agent of agents) await linkSkill(name, "global", agent);
};

test("a link's agents come from disk, a copy's from the entry's directories that are present", async () => {
  await linkInto("linked", "claude");
  await mkdir(join(skillsDir("global", "opencode"), "linked"), { recursive: true });
  expect(await locationOf(entry("linked"), "global")).toEqual({
    kind: "link",
    agents: ["claude"],
    occupied: ["claude"],
  });

  await copySkill("copied", files, "global", "claude", false);
  await mkdir(join(skillsDir("global", "opencode"), "copied"), { recursive: true });
  expect(await locationOf(entry("copied", ["claude", "universal"]), "global")).toEqual({
    kind: "agent-copy",
    agents: ["claude"],
    occupied: ["claude"],
  });
});

test("an agent copy reached through a dangling symlink is missing, install plans to rewrite it, and remove deletes the link", async () => {
  await copySkill("npx", files, "global", "universal", false);
  const claudeCopy = skillPath("npx", "global", "claude");
  await mkdir(dirname(claudeCopy), { recursive: true });
  await symlink(relative(dirname(claudeCopy), skillPath("npx", "global", "universal")), claudeCopy);
  const npx = entry("npx", ["universal", "claude"]);
  expect(await locationOf(npx, "global")).toEqual({
    kind: "agent-copy",
    agents: ["universal", "claude"],
    occupied: ["universal", "claude"],
  });

  await rm(skillPath("npx", "global", "universal"), { recursive: true });
  const location = await locationOf(npx, "global");
  expect(location).toEqual({ kind: "agent-copy", agents: [], occupied: ["claude"] });
  expect(await installedPaths(npx, "global")).toEqual([]);
  expect([...(await modifiedSkills([npx], "global"))]).toEqual([]);
  expect(await installDestination(npx, "global", ["claude"])).toEqual({
    kind: "agent-copy",
    scope: "global",
    agents: ["universal", "claude"],
    managed: ["universal", "claude"],
  });

  await removeInstalledSkill("npx", "global", location);
  expect(await lstat(claudeCopy).catch(() => null)).toBeNull();
});

test("a link counts an agent only when its link leads to the canonical copy, and occupies every managed link", async () => {
  await linkInto("retargeted", "claude", "opencode");
  const claudeLink = skillPath("retargeted", "global", "claude");
  await rm(claudeLink);
  await symlink(relative(dirname(claudeLink), canonicalPath("missing", "global")), claudeLink);
  expect(await locationOf(entry("retargeted"), "global")).toEqual({
    kind: "link",
    agents: ["opencode"],
    occupied: ["claude", "opencode"],
  });
  expect(await lackingAgents(entry("retargeted"), "global", ["claude", "opencode"])).toEqual([
    "claude",
  ]);

  await rm(skillPath("retargeted", "global", "opencode"));
  const location = await locationOf(entry("retargeted"), "global");
  expect(location).toEqual({ kind: "link", agents: [], occupied: ["claude"] });

  await removeInstalledSkill("retargeted", "global", location);
  expect(await lstat(claudeLink).catch(() => null)).toBeNull();

  await linkInto("orphaned", "claude");
  await rm(canonicalPath("orphaned", "global"), { recursive: true });
  expect(await locationOf(entry("orphaned"), "global")).toEqual({
    kind: "link",
    agents: [],
    occupied: ["claude"],
  });
  expect(await lackingAgents(entry("orphaned"), "global", ["claude"])).toEqual(["claude"]);
});

test("a disabled entry owns nothing at its old path and reports no edits", async () => {
  await copySkill("replaced", files, "global", "claude", false);
  await writeFile(join(skillPath("replaced", "global", "claude"), "SKILL.md"), "someone else\n");
  const copy = { ...entry("replaced", ["claude"]), disabled: true as const };
  expect(await locationOf(copy, "global")).toEqual({
    kind: "agent-copy",
    agents: [],
    occupied: [],
  });
  expect([...(await modifiedSkills([copy], "global"))]).toEqual([]);
  await expect(installDestination(copy, "global", [])).rejects.toThrow("exists but is unmanaged");
  await rm(skillPath("replaced", "global", "claude"), { recursive: true });
  expect(await installDestination(copy, "global", [])).toEqual({
    kind: "agent-copy",
    scope: "global",
    createOnly: true,
    agents: ["claude"],
    managed: [],
  });

  await linkInto("relinked", "claude");
  const link = { ...entry("relinked"), disabled: true as const };
  expect(await locationOf(link, "global")).toEqual({ kind: "link", agents: [], occupied: [] });

  const pathCopy = { ...entry("pathed"), copy: true as const, copyPath: "vendor" };
  expect(await installDestination(pathCopy, "project", [])).toMatchObject({ managed: true });
  expect(await installDestination({ ...pathCopy, disabled: true as const }, "project", [])).toEqual(
    {
      kind: "path-copy",
      scope: "project",
      createOnly: true,
      root: "vendor",
      managed: false,
    },
  );
});

test("lackingAgents names the chosen agents without a link, unmanaged entries included", async () => {
  await linkInto("partial", "claude");
  await mkdir(join(skillsDir("global", "opencode"), "partial"), { recursive: true });

  expect(
    await lackingAgents(entry("partial"), "global", ["claude", "opencode", "universal"]),
  ).toEqual(["opencode", "universal"]);
  expect(await lackingAgents(entry("partial"), "global", ["claude"])).toEqual([]);
});

test("lackingAgents for a copy entry trusts only the directories the entry names", async () => {
  await copySkill("partial-copy", files, "global", "claude", false);
  await mkdir(join(skillsDir("global", "opencode"), "partial-copy"), { recursive: true });

  expect(
    await lackingAgents(entry("partial-copy", ["claude"]), "global", [
      "claude",
      "opencode",
      "universal",
    ]),
  ).toEqual(["opencode", "universal"]);
  expect(
    await lackingAgents(entry("partial-copy", ["claude", "universal"]), "global", [
      "claude",
      "universal",
    ]),
  ).toEqual(["universal"]);
});

test("shortfallOf asks to restore a path copy only while it is missing", async () => {
  const project = join(tmp, "restore-project");
  await mkdir(join(project, ".git"), { recursive: true });
  const skill = { ...entry("demo"), copy: true as const, copyPath: "published" };
  const previous = process.cwd();
  process.chdir(project);
  try {
    expect(await shortfallOf(skill, "project", [])).toEqual({ agents: [], restore: true });

    const target = await pathCopyTarget("demo", "published");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "SKILL.md"), "hello\n");
    expect(await shortfallOf(skill, "project", [])).toEqual({ agents: [], restore: false });
  } finally {
    process.chdir(previous);
  }
});

test("modifiedSkills names only the entries whose canonical copy drifted", async () => {
  await linkInto("clean", "claude");
  await linkInto("touched", "claude");
  await writeFile(join(canonicalPath("touched", "global"), "SKILL.md"), "hand edit\n");
  const entries = [
    entry("clean"),
    entry("touched"),
    { ...entry("absent"), integrity: "sha256-mZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZk=" },
  ];
  expect([...(await modifiedSkills(entries, "global"))]).toEqual(["touched"]);
  expect(existsSync(canonicalPath("clean", "global"))).toBe(true);
});

test("modifiedSkills reads a copy entry's directories", async () => {
  await copySkill("dup", files, "global", "claude", false);
  await copySkill("dup", files, "global", "universal", false);
  const dup = entry("dup", ["claude", "universal"]);
  expect([...(await modifiedSkills([dup], "global"))]).toEqual([]);
  await writeFile(join(skillPath("dup", "global", "universal"), "SKILL.md"), "edited\n");
  expect([...(await modifiedSkills([dup], "global"))]).toEqual(["dup"]);
  await rm(skillPath("dup", "global", "universal"), { recursive: true });
  expect([...(await modifiedSkills([dup], "global"))]).toEqual([]);
});

test("addDestination treats a copy entry's agents as managed and records the entry", () => {
  const lock = emptyLock();
  const dest = { scope: "global" as const, agents: ["opencode" as const], lock };
  const link = { kind: "link" as const, ...dest };
  expect(addDestination(entry("fresh", ["claude"]), { ...dest, copy: true })).toEqual({
    kind: "agent-copy",
    ...dest,
    managed: ["claude"],
  });
  expect(addDestination(undefined, { ...dest, copy: true })).toEqual({
    kind: "agent-copy",
    ...dest,
    managed: [],
  });
  expect(addDestination(entry("fresh"), { ...dest, copy: false })).toEqual({
    ...link,
    managed: true,
  });
  expect(addDestination(undefined, { ...dest, copy: false })).toEqual({ ...link, managed: false });
  expect(
    addDestination({ ...entry("fresh"), copy: true, copyPath: "docs" }, { ...dest, copy: false }),
  ).toEqual({ ...link, managed: false });
  expect(addDestination(entry("fresh", ["claude"]), { ...dest, copy: false })).toEqual({
    kind: "agent-copy",
    ...dest,
    managed: ["claude"],
  });
  expect(addDestination(entry("fresh"), { ...dest, copy: true })).toEqual({
    ...link,
    managed: true,
  });
});

test("updateDestination rewrites the held agents, else the default cover", async () => {
  const lock = emptyLock();
  expect(await updateDestination(entry("copied", ["claude", "universal"]), "global", lock)).toEqual(
    {
      destination: {
        kind: "agent-copy",
        scope: "global",
        agents: ["claude", "universal"],
        lock,
        managed: ["claude", "universal"],
      },
      defaulted: false,
    },
  );

  await linkInto("linked-up", "opencode");
  expect(await updateDestination(entry("linked-up"), "global", lock)).toEqual({
    destination: { kind: "link", scope: "global", agents: ["opencode"], lock, managed: true },
    defaulted: false,
  });

  expect(await updateDestination(entry("nowhere"), "global", lock)).toEqual({
    destination: { kind: "link", scope: "global", agents: ["claude"], lock, managed: true },
    defaulted: true,
  });
});

test("installDestination writes only missing and modified copies, and links where chosen", async () => {
  await copySkill("inst", files, "global", "claude", false);
  await copySkill("inst", files, "global", "opencode", false);
  await writeFile(join(skillPath("inst", "global", "opencode"), "SKILL.md"), "edited\n");
  const managed: AgentId[] = ["claude", "opencode", "universal"];
  expect(await installDestination(entry("inst", managed), "global", ["claude"])).toEqual({
    kind: "agent-copy",
    scope: "global",
    agents: ["universal", "opencode"],
    managed,
  });
  expect(await installDestination(entry("inst-link"), "global", ["claude", "universal"])).toEqual({
    kind: "link",
    scope: "global",
    agents: ["claude", "universal"],
    managed: true,
  });
});

test("installedPath returns a present agent copy instead of the canonical link directory", async () => {
  await copySkill("concrete", files, "global", "universal", false);
  expect(await installedPath(entry("concrete", ["claude", "universal"]), "global")).toBe(
    skillPath("concrete", "global", "universal"),
  );
});

test("installedPaths returns every present agent copy", async () => {
  await copySkill("copies", files, "global", "claude", false);
  await copySkill("copies", files, "global", "opencode", false);
  expect(
    await installedPaths(entry("copies", ["universal", "claude", "opencode"]), "global"),
  ).toEqual([skillPath("copies", "global", "claude"), skillPath("copies", "global", "opencode")]);
});

const recordedLink = (name: string, agents: AgentId[]): LockEntry & { name: string } => ({
  ...entry(name),
  agents,
});

test("installDestination links a link entry to its recorded agents, not the chosen ones", async () => {
  expect(
    await installDestination(recordedLink("inst-recorded", ["universal"]), "global", ["claude"]),
  ).toEqual({ kind: "link", scope: "global", agents: ["universal"], managed: true });
});

test("updateDestination relinks the recorded agents and the agents linked on disk", async () => {
  const lock = emptyLock();
  await linkInto("up-recorded", "opencode");
  expect(
    await updateDestination(recordedLink("up-recorded", ["universal"]), "global", lock),
  ).toEqual({
    destination: {
      kind: "link",
      scope: "global",
      agents: ["universal", "opencode"],
      lock,
      managed: true,
    },
    defaulted: false,
  });
});

test("holdsOwnSource is true only for a local entry whose source is one of its own copies", async () => {
  await copySkill("own", files, "global", "claude", false);
  const own = skillPath("own", "global", "claude");
  const local = (path: string): InstalledSkill => ({
    ...entry("own", ["claude"]),
    source: "local:/",
    path: path.slice(1),
  });
  expect(await holdsOwnSource(local(own), "global")).toBe(true);
  expect(await holdsOwnSource(local(join(tmp, "elsewhere", "own")), "global")).toBe(false);
  expect(await holdsOwnSource(entry("own", ["claude"]), "global")).toBe(false);
});

test("onlyCopies names the real folders that nothing can restore", async () => {
  for (const agent of ["claude", "universal"] as const) {
    await copySkill("sole", files, "global", agent, false);
  }
  const [claude, universal] = (["claude", "universal"] as const).map((agent) =>
    skillPath("sole", "global", agent),
  ) as [string, string];
  const from = (dir: string): InstalledSkill => ({
    ...entry("sole", ["claude", "universal"]),
    source: "local:/",
    path: dir.slice(1),
  });
  const elsewhere = join(tmp, "sole-elsewhere");
  await mkdir(elsewhere);
  const both = expect.arrayContaining([claude, universal]);

  expect(await onlyCopies(from(claude), "global")).toEqual(both);
  expect(await onlyCopies(from(join(claude, "scripts")), "global")).toEqual(both);
  expect(await onlyCopies(from(elsewhere), "global")).toEqual(both);
  expect(await onlyCopies({ ...from(claude), disabled: true }, "global")).toEqual([]);
  expect(await onlyCopies(entry("sole", ["claude", "universal"]), "global")).toEqual([]);

  await writeFile(join(elsewhere, "SKILL.md"), "hello\n");
  expect(await onlyCopies(from(elsewhere), "global")).toEqual([]);

  await rm(claude, { recursive: true });
  await symlink(universal, claude);
  expect(await onlyCopies(from(universal), "global")).toEqual([universal]);
  await rm(universal, { recursive: true });
  expect(await onlyCopies(from(universal), "global")).toEqual([]);
});
