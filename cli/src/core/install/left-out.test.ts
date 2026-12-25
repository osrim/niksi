import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DetectedAgent } from "./agents.ts";
import type { InstalledSkill } from "./destination.ts";
import { leftOutSkills } from "./left-out.ts";
import { captureEnv } from "../../test-env.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const kiro: DetectedAgent = { display: "Kiro", reads: ["kiro"] };
const cursor: DetectedAgent = { display: "Cursor", reads: ["universal", "claude"] };
const cline: DetectedAgent = { display: "Cline", reads: ["cline", "claude"] };

const restoreEnv = captureEnv("HOME");
const cwd = process.cwd();
let tmp: string;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-left-out-unit-")));
  process.env.HOME = join(tmp, "home");
  await mkdir(join(tmp, "project", ".git"), { recursive: true });
  process.chdir(join(tmp, "project"));
});

afterAll(async () => {
  process.chdir(cwd);
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const skill = (name: string, entry: Partial<InstalledSkill> = {}): InstalledSkill => ({
  name,
  source: "https://github.com/acme/skills",
  path: `skills/${name}`,
  commit: COMMIT,
  branch: "main",
  integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  track: "auto",
  agents: ["claude"],
  ...entry,
});

const local = (name: string, source: string, dir: string): InstalledSkill => {
  const { commit: _, branch: __, ...entry } = skill(name, { source, root: dir, path: dir });
  return entry;
};

const commands = (skills: InstalledSkill[], inUse = [kiro]): string[] =>
  leftOutSkills(skills, "project", inUse).map(({ command }) => command);

test("skills of one source and commit share a command that keeps their current agents", () => {
  expect(commands([skill("alpha"), skill("bravo", { tag: "v1.0.0" })])).toEqual([
    `nik add https://github.com/acme/skills@${COMMIT} skills/alpha skills/bravo -p --agent claude,kiro`,
  ]);
  expect(leftOutSkills([skill("alpha")], "global", [kiro])[0]!.command).toEndWith(
    " -g --agent claude,kiro",
  );
});

test("a different commit, agent list, or placement gets a command of its own", () => {
  expect(
    commands([
      skill("alpha"),
      skill("bravo", { commit: COMMIT.replaceAll("0", "f") }),
      skill("charlie", { agents: ["claude", "opencode"] }),
      skill("delta", { copy: true }),
    ]),
  ).toEqual([
    `nik add https://github.com/acme/skills@${COMMIT} skills/alpha -p --agent claude,kiro`,
    `nik add https://github.com/acme/skills@${COMMIT.replaceAll("0", "f")} skills/bravo -p --agent claude,kiro`,
    `nik add https://github.com/acme/skills@${COMMIT} skills/charlie -p --agent claude,opencode,kiro`,
    `nik add https://github.com/acme/skills@${COMMIT} skills/delta -p --agent claude,kiro --copy`,
  ]);
});

test("an agent that reads one of the recorded directories is not left out", () => {
  expect(commands([skill("alpha")], [cursor])).toEqual([]);
  expect(commands([skill("alpha")], [cline])).toEqual([]);
  expect(commands([skill("alpha")], [cursor, kiro])).toEqual([]);
  expect(commands([skill("alpha")], [])).toEqual([]);
});

test("a path copy and an entry without recorded agents have nothing to extend", () => {
  const { agents: _, ...unrecorded } = skill("bravo");
  const { agents: __, ...pathCopy } = skill("alpha", { copy: true, copyPath: "docs" });
  expect(commands([pathCopy, unrecorded])).toEqual([]);
});

test("the directory to add is the one the person chose", () => {
  const entry = [skill("alpha", { agents: ["kiro"] })];
  expect(commands(entry, [cursor])[0]).toEndWith("--agent universal,kiro");
  expect(leftOutSkills(entry, "project", [cursor], ["claude"])[0]!.command).toEndWith(
    "--agent claude,kiro",
  );
});

test("the command opens the discovery root the entry records", () => {
  expect(
    commands([
      skill("alpha", { root: "deep/set", path: "deep/set/alpha" }),
      skill("bravo", { root: "deep/bravo", path: "deep/bravo" }),
      skill("charlie", { source: "git@acme.dev:team/skills.git" }),
      skill("delta", { path: "" }),
    ]),
  ).toEqual([
    `nik add https://github.com/acme/skills/tree/${COMMIT}/deep/set alpha -p --agent claude,kiro`,
    `nik add https://github.com/acme/skills/tree/${COMMIT}/deep/bravo bravo -p --agent claude,kiro`,
    `nik add git@acme.dev:team/skills.git@${COMMIT} skills/charlie -p --agent claude,kiro`,
    `nik add https://github.com/acme/skills@${COMMIT} delta -p --agent claude,kiro`,
  ]);
});

test("a local path is quoted for the shell and never reads as a ref", () => {
  expect(
    commands([
      local("alpha", "local:.", "my skills/alpha"),
      local("bravo", "local:.", "skills/bravo@2"),
      local("charlie", "local:/", "opt/skills/charlie"),
    ]),
  ).toEqual([
    "nik add './my skills/alpha/' alpha -p --agent claude,kiro",
    "nik add ./skills/bravo@2/ bravo -p --agent claude,kiro",
    "nik add /opt/skills/charlie/ charlie -p --agent claude,kiro",
  ]);
  expect(commands([local("delta", "local:.", "skills/#delta")])).toEqual([]);
});
