import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureEnv } from "../../test-env.ts";
import type { SkillFile } from "../skill/files.ts";
import { integrityOf } from "../skill/integrity.ts";
import { applySkill, type Destination } from "./apply.ts";
import { readRecord } from "./install-record.ts";
import { removeLeftovers } from "./leftovers.ts";
import { emptyLock, type Lockfile } from "./lockfile.ts";

const FILES: SkillFile[] = [
  { path: "SKILL.md", content: Buffer.from("hello\n"), mode: "100644" },
  { path: "scripts/run.sh", content: Buffer.from("echo hi\n"), mode: "100755" },
];
const LINK: Destination = { kind: "link", scope: "project", agents: ["claude", "universal"] };
const COPIES: Destination = {
  kind: "agent-copy",
  scope: "project",
  agents: ["claude", "universal"],
  managed: [],
};
const PATH_COPY: Destination = {
  kind: "path-copy",
  scope: "project",
  root: "vendor",
  managed: false,
};

let tmp: string;
let root: string;
let count = 0;
const cwd = process.cwd();
const restoreEnv = captureEnv("HOME", "NIKSI_HOME", "CLAUDE_HOME", "XDG_CONFIG_HOME");

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-leftovers-test-")));
  process.env.HOME = tmp;
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  process.env.CLAUDE_HOME = join(tmp, "claude-home");
  process.env.XDG_CONFIG_HOME = join(tmp, "xdg-config");
});

beforeEach(async () => {
  root = join(tmp, `project-${count++}`);
  await mkdir(join(root, ".git"), { recursive: true });
  process.chdir(root);
});

afterEach(() => process.chdir(cwd));

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const apply = async (destination: Destination, name = "demo", lock?: Lockfile): Promise<void> => {
  await applySkill(
    {
      name,
      source: "https://github.com/acme/skills",
      path: `skills/${name}`,
      revision: { commit: "a".repeat(40), branch: "main", track: "auto" },
      files: () => Promise.resolve(FILES),
    },
    lock ? { ...destination, lock } : destination,
  );
};

const at = (...path: string[]): string => join(root, ...path);

const writeSkill = async (dir: string): Promise<void> => {
  await mkdir(join(dir, "scripts"), { recursive: true });
  await writeFile(join(dir, "SKILL.md"), "hello\n");
  await writeFile(join(dir, "scripts", "run.sh"), "echo hi\n");
  await chmod(join(dir, "scripts", "run.sh"), 0o755);
};

const plant = async (skills: Record<string, unknown>): Promise<void> => {
  await mkdir(at(".niksi"), { recursive: true });
  await writeFile(at(".niksi", "installed.json"), JSON.stringify({ version: 1, skills }));
};

const planted = (placement: unknown, created: string[] = []): unknown => ({
  integrity: integrityOf(FILES),
  label: "v1.0.0",
  placement,
  created,
});

const kinds = async (lock = emptyLock()): Promise<[string, string][]> =>
  (await removeLeftovers("project", lock)).map(({ name, kind }) => [name, kind]);

test("removeLeftovers keeps every skill the lockfile still enables", async () => {
  const lock = emptyLock();
  await apply(LINK, "demo", lock);

  expect(await kinds(lock)).toEqual([]);

  expect(existsSync(at(".claude", "skills", "demo", "SKILL.md"))).toBe(true);
});

test("removeLeftovers removes a dropped skill from every place and forgets it", async () => {
  await apply(LINK, "linked");
  await apply(COPIES, "copied");
  await apply(PATH_COPY, "exported");

  expect(await kinds()).toEqual([
    ["linked", "removed"],
    ["copied", "removed"],
    ["exported", "removed"],
  ]);

  for (const dir of [".niksi/skills", ".claude/skills", ".agents/skills", "vendor"]) {
    for (const name of ["linked", "copied", "exported"]) {
      expect(await lstat(at(dir, name)).catch(() => null)).toBeNull();
    }
  }
  expect(await kinds()).toEqual([]);
});

test("removeLeftovers leaves both agent copies when one was edited", async () => {
  await apply(COPIES);
  await writeFile(at(".agents", "skills", "demo", "SKILL.md"), "mine\n");

  const [leftover] = await removeLeftovers("project", emptyLock());

  expect(leftover).toEqual({
    name: "demo",
    disabled: false,
    kind: "edited",
    paths: [at(".claude", "skills", "demo"), at(".agents", "skills", "demo")],
  });
  expect(existsSync(at(".claude", "skills", "demo", "SKILL.md"))).toBe(true);
});

test.each([
  ["installed packages", "node_modules/left-pad"],
  ["a Git repository", "scripts/.git"],
  ["an empty directory", "output"],
])("removeLeftovers keeps a skill that holds %s, which integrity skips", async (_, extra) => {
  await apply(LINK);
  await mkdir(at(".niksi", "skills", "demo", extra), { recursive: true });

  expect(await kinds()).toEqual([["demo", "edited"]]);

  expect(existsSync(at(".niksi", "skills", "demo", extra))).toBe(true);
  expect(existsSync(at(".claude", "skills", "demo", "SKILL.md"))).toBe(true);
});

test.each([
  ["a canonical copy", ".niksi/skills", { kind: "link", agents: [] }],
  ["an agent copy", ".claude/skills", { kind: "agent-copy", agents: ["claude"] }],
  ["a path copy", "src", { kind: "path-copy", copyPath: "src" }],
])("a planted record does not delete %s that niksi did not write", async (_, dir, placement) => {
  await writeSkill(at(dir, "demo"));
  await plant({ demo: planted(placement, ["1", "2", "3"]) });

  expect(await kinds()).toEqual([["demo", "not-created"]]);

  expect(await readFile(at(dir, "demo", "SKILL.md"), "utf8")).toBe("hello\n");
});

test("removeLeftovers keeps a directory that replaced the one niksi wrote", async () => {
  await apply(COPIES);
  const dir = at(".claude", "skills", "demo");
  await rename(dir, at("aside"));
  await writeSkill(dir);

  expect(await kinds()).toEqual([["demo", "not-created"]]);

  expect(existsSync(join(dir, "SKILL.md"))).toBe(true);
});

test("removeLeftovers ignores planted paths outside the skill's own places", async () => {
  await writeSkill(join(tmp, "victim"));
  await plant({
    "../victim": planted({ kind: "agent-copy", agents: ["claude"] }),
    victim: planted({ kind: "path-copy", copyPath: ".." }),
  });

  expect(await kinds()).toEqual([]);

  expect(existsSync(join(tmp, "victim", "SKILL.md"))).toBe(true);
});

test("removeLeftovers deletes only links that lead to the skill's own canonical copy", async () => {
  await apply({ ...LINK, agents: ["claude"] });
  await writeSkill(at("mine"));
  await mkdir(at(".agents", "skills"), { recursive: true });
  await mkdir(at(".opencode", "skills"), { recursive: true });
  await symlink("../../mine", at(".agents", "skills", "demo"));
  await symlink("../../.niksi/skills/other", at(".opencode", "skills", "demo"));

  expect(await kinds()).toEqual([["demo", "removed"]]);

  expect(await lstat(at(".claude", "skills", "demo")).catch(() => null)).toBeNull();
  expect((await lstat(at(".agents", "skills", "demo"))).isSymbolicLink()).toBe(true);
  expect((await lstat(at(".opencode", "skills", "demo"))).isSymbolicLink()).toBe(true);
  expect(existsSync(at("mine", "SKILL.md"))).toBe(true);
});

test.each([".niksi", ".niksi/skills", ".niksi/skills/demo"])(
  "removeLeftovers deletes nothing through a symlinked %s",
  async (link) => {
    await apply(LINK);
    const elsewhere = join(tmp, `elsewhere-${count}`);
    await rename(at(link), elsewhere);
    await symlink(elsewhere, at(link));

    const found = await kinds();

    expect(found.every(([, kind]) => kind !== "removed")).toBe(true);
    const demo = join(elsewhere, ".niksi/skills/demo".slice(link.length));
    expect(await readFile(join(demo, "SKILL.md"), "utf8")).toBe("hello\n");
    expect(existsSync(at(".claude", "skills", "demo", "SKILL.md"))).toBe(true);
  },
);

test("a skill renamed only in case keeps the directory both names share", async () => {
  const lock = emptyLock();
  await apply(COPIES, "Demo", lock);
  if (!existsSync(at(".claude", "skills", "demo"))) return;
  const { Demo } = await readRecord("project");
  await plant({ demo: Demo });

  expect(await kinds(lock)).toEqual([]);

  expect(existsSync(at(".claude", "skills", "Demo", "SKILL.md"))).toBe(true);
});

test("a skill that is its own source is never a leftover to delete", async () => {
  await writeSkill(at(".claude", "skills", "demo"));
  await applySkill(
    {
      name: "demo",
      source: "local:./.claude/skills/demo",
      path: "",
      revision: { track: "auto" },
      files: () => Promise.resolve(FILES),
    },
    { ...COPIES, agents: ["claude"], managed: ["claude"] } as Destination,
  );

  expect(await kinds()).toEqual([["demo", "not-created"]]);

  expect(existsSync(at(".claude", "skills", "demo", "SKILL.md"))).toBe(true);
});

test.skipIf(process.getuid?.() === 0)(
  "removeLeftovers reports a skill it could not remove and continues with the next",
  async () => {
    await apply(PATH_COPY, "stuck");
    await apply(LINK, "free");
    await chmod(at("vendor"), 0o555);

    const found = await kinds();
    await chmod(at("vendor"), 0o755);

    expect(found).toEqual([
      ["stuck", "failed"],
      ["free", "removed"],
    ]);
  },
);
