import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import * as fsp from "node:fs/promises";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { captureEnv } from "../../test-env.ts";
import type { SkillFile } from "../skill/files.ts";
import { integrityOf } from "../skill/integrity.ts";
import type { AgentId } from "./agents.ts";
import { applySkill, type Destination } from "./apply.ts";
import { removeInstalledSkill } from "./destination.ts";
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
  process.env.XDG_CONFIG_HOME = join(tmp, "xdg-config");
});

beforeEach(async () => {
  root = join(tmp, `project-${count++}`);
  process.env.CLAUDE_HOME = join(tmp, `claude-home-${count}`);
  await mkdir(join(root, ".git"), { recursive: true });
  process.chdir(root);
});

afterEach(() => {
  mock.restore();
  process.chdir(cwd);
});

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

const plant = async (name: string, placement: unknown, paths: string[] = []): Promise<void> => {
  const guess = { kind: "directory", integrity: integrityOf(FILES), inode: "1", born: "1" };
  const written = paths.map((path) => Object.assign({ path }, guess));
  await mkdir(at(".niksi", "installed"), { recursive: true });
  await writeFile(
    at(".niksi", "installed", `${name}.json`),
    JSON.stringify({ version: 1, name, label: "v1.0.0", placement, written }),
  );
};

const recordFiles = (): Promise<string[]> =>
  Array.fromAsync(new Bun.Glob("**/*.json").scan({ cwd: at(".niksi"), absolute: true }));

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
    ["copied", "removed"],
    ["exported", "removed"],
    ["linked", "removed"],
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
  await plant("demo", placement, [`${dir}/demo`]);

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
  await plant("victim", { kind: "path-copy", copyPath: ".." }, ["../victim"]);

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
  await plant("demo", { kind: "agent-copy", agents: ["claude", "universal"] });

  expect(await kinds(lock)).toEqual([]);

  expect(existsSync(at(".claude", "skills", "Demo", "SKILL.md"))).toBe(true);
});

test.each([
  ["an agent copy", ".claude/skills", { ...COPIES, agents: ["claude"], managed: ["claude"] }],
  ["a path copy", "vendor", { ...PATH_COPY, managed: true }],
] as [string, string, Destination][])(
  "%s that became its own source is no longer a leftover to delete",
  async (_, dir, destination) => {
    await apply(destination);
    await applySkill(
      {
        name: "demo",
        source: `local:./${dir}/demo`,
        path: "",
        revision: { track: "auto" },
        integrity: integrityOf(FILES),
        files: () => Promise.resolve(FILES),
      },
      destination,
    );

    expect(await kinds()).toEqual([["demo", "not-created"]]);

    expect(existsSync(at(dir, "demo", "SKILL.md"))).toBe(true);
  },
);

test.skipIf(process.getuid?.() === 0)(
  "removeLeftovers reports a skill it could not remove and continues with the next",
  async () => {
    await apply(PATH_COPY, "stuck");
    await apply(LINK, "free");
    await chmod(at("vendor"), 0o555);

    const found = await kinds();
    await chmod(at("vendor"), 0o755);

    expect(found).toEqual([
      ["free", "removed"],
      ["stuck", "failed"],
    ]);
  },
);

test.each([
  ["a canonical copy", LINK, ".niksi/skills"],
  ["an agent copy", COPIES, ".agents/skills"],
  ["a path copy", PATH_COPY, "vendor"],
] as const)(
  "removeLeftovers keeps an edit that is saved to %s after the inspection",
  async (_, destination, dir) => {
    await apply(destination);
    const edited = at(dir, "demo", "SKILL.md");
    let saved = false;
    const saveFirst =
      <A extends unknown[], R>(change: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        if (!saved) {
          saved = true;
          await writeFile(edited, "saved late\n");
        }
        return change(...args);
      };
    const { rename: realRename, rm: realRm } = { ...fsp };
    spyOn(fsp, "rename").mockImplementation(saveFirst(realRename));
    spyOn(fsp, "rm").mockImplementation(saveFirst(realRm));

    const found = await kinds();
    mock.restore();

    expect(await readFile(edited, "utf8")).toBe("saved late\n");
    expect(found).toEqual([["demo", "edited"]]);
    if (destination.kind !== "path-copy") {
      expect(existsSync(at(".claude", "skills", "demo", "SKILL.md"))).toBe(true);
      expect(existsSync(at(".agents", "skills", "demo", "SKILL.md"))).toBe(true);
    }
  },
);

test.each([".claude", ".claude/skills"])(
  "removeLeftovers deletes nothing from the global skills that %s now links to",
  async (link) => {
    await apply(COPIES);
    const target = join(process.env.CLAUDE_HOME!, link.slice(".claude".length));
    await mkdir(dirname(target), { recursive: true });
    await rename(at(link), target);
    await symlink(target, at(link));

    expect(await kinds()).toEqual([["demo", "not-created"]]);

    const copy = join(process.env.CLAUDE_HOME!, "skills", "demo", "SKILL.md");
    expect(await readFile(copy, "utf8")).toBe("hello\n");
    expect(existsSync(at(".agents", "skills", "demo", "SKILL.md"))).toBe(true);
  },
);

test("removeLeftovers keeps the canonical copy while a link niksi did not make leads to it", async () => {
  await apply({ ...LINK, agents: ["claude"] });
  await mkdir(at(".agents", "skills"), { recursive: true });
  await symlink("../../.niksi/skills/demo", at(".agents", "skills", "demo"));

  expect(await kinds()).toEqual([["demo", "not-created"]]);

  expect(await readFile(at(".agents", "skills", "demo", "SKILL.md"), "utf8")).toBe("hello\n");
  expect(await readFile(at(".claude", "skills", "demo", "SKILL.md"), "utf8")).toBe("hello\n");
});

test("removeLeftovers keeps a dangling link that only a copied record claims", async () => {
  await apply(LINK);
  const other = join(tmp, `copied-${count}`);
  await mkdir(join(other, ".git"), { recursive: true });
  await mkdir(join(other, ".claude", "skills"), { recursive: true });
  await cp(at(".niksi"), join(other, ".niksi"), { recursive: true });
  await rm(join(other, ".niksi", "skills"), { recursive: true });
  const link = join(other, ".claude", "skills", "demo");
  await symlink("../../.niksi/skills/demo", link);
  process.chdir(other);

  expect(await kinds()).toEqual([["demo", "not-created"]]);

  expect(await readlink(link)).toBe("../../.niksi/skills/demo");
});

test("removeLeftovers keeps a directory that got the inode number of the one niksi wrote", async () => {
  await apply(PATH_COPY);
  const dir = at("vendor", "demo");
  const before = String((await lstat(dir)).ino);
  await rename(dir, at("aside"));
  await writeSkill(dir);
  const reused = String((await lstat(dir)).ino);
  for (const file of await recordFiles()) {
    await writeFile(file, (await readFile(file, "utf8")).replaceAll(before, reused));
  }

  expect(await kinds()).toEqual([["demo", "not-created"]]);

  expect(await readFile(join(dir, "SKILL.md"), "utf8")).toBe("hello\n");
});

test("a linked skill renamed only in case keeps the link both names share", async () => {
  const lock = emptyLock();
  await apply(LINK, "demo", lock);
  if (!existsSync(at(".claude", "skills", "Demo"))) return;
  lock.skills = { Demo: lock.skills["demo"]! };
  await writeFile(at(".niksi", "skills", "demo", "SKILL.md"), "mine\n");

  expect(await kinds(lock)).toEqual([]);

  expect(await readFile(at(".claude", "skills", "Demo", "SKILL.md"), "utf8")).toBe("mine\n");
  expect(await readFile(at(".agents", "skills", "Demo", "SKILL.md"), "utf8")).toBe("mine\n");
});

test("removeLeftovers knows every skill of parallel writers, and none that one removed", async () => {
  const names = ["alpha", "bravo", "charlie", "delta"];
  const gone = ["echo", "foxtrot"];
  for (const name of gone) await apply(COPIES, name);
  const agents: AgentId[] = ["claude", "universal"];
  await Promise.all([
    ...names.map((name) => apply(COPIES, name)),
    ...gone.map((name) =>
      removeInstalledSkill(name, "project", { kind: "agent-copy", agents, occupied: agents }),
    ),
  ]);

  const records = await Promise.all((await recordFiles()).map((file) => readFile(file, "utf8")));
  expect(records.join("\n")).not.toMatch(/echo|foxtrot/u);
  expect((await kinds()).toSorted()).toEqual(names.map((name) => [name, "removed"]));

  for (const name of names) expect(existsSync(at(".claude", "skills", name))).toBe(false);
});
