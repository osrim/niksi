import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import * as fsp from "node:fs/promises";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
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
import { applySkill, type Destination } from "./apply.ts";
import { removeInstalledSkill } from "./destination.ts";
import { removeLeftovers } from "./leftovers.ts";
import { emptyLock, loadLock, writeLock, type Lockfile } from "./lockfile.ts";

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

const plant = async (name: string, entry: object, paths: string[] = []): Promise<void> => {
  const guess = { integrity: integrityOf(FILES), inode: "1", born: "1" };
  const written = paths.map((path) => Object.assign({ path }, guess));
  await mkdir(at(".niksi", "installed"), { recursive: true });
  await writeFile(
    at(".niksi", "installed", `${name}.json`),
    JSON.stringify({ version: 1, scope: "project", name, label: "v1.0.0", ...entry, written }),
  );
};

const recordFiles = (): Promise<string[]> =>
  Array.fromAsync(new Bun.Glob("**/installed/*.json").scan({ cwd: at(".niksi"), absolute: true }));

const link = async (path: string, target: string): Promise<string> => {
  await mkdir(dirname(path), { recursive: true });
  await symlink(target, path);
  return path;
};

const read = (...path: string[]): Promise<string> => readFile(at(...path), "utf8");

const found = async (lock = emptyLock()): Promise<[string, string, string[]?][]> =>
  (await removeLeftovers("project", lock)).map((leftover) =>
    "paths" in leftover
      ? [leftover.name, leftover.kind, leftover.paths.map((path) => path.replace(`${root}/`, ""))]
      : [leftover.name, leftover.kind],
  );

const kinds = async (lock?: Lockfile): Promise<string[][]> =>
  (await found(lock)).map(([name, kind]) => [name, kind]);

test("removeLeftovers keeps every skill the lockfile still enables", async () => {
  const lock = emptyLock();
  await apply(LINK, "demo", lock);

  expect(await kinds(lock)).toEqual([]);

  expect(await read(".claude", "skills", "demo", "SKILL.md")).toBe("hello\n");
});

test("removeLeftovers removes a dropped linked skill with its links and forgets it", async () => {
  await apply(LINK);

  expect(await found()).toEqual([["demo", "removed"]]);

  for (const dir of [".niksi/skills", ".claude/skills", ".agents/skills"]) {
    expect(await readdir(at(dir))).toEqual([]);
  }
  expect(await recordFiles()).toEqual([]);
  expect(await kinds()).toEqual([]);
});

test.each([
  ["agent copies", COPIES, [".agents/skills/demo", ".claude/skills/demo"]],
  ["a path copy", PATH_COPY, ["vendor/demo"]],
] as const)(
  "removeLeftovers never deletes %s, and names them each time",
  async (_, copy, paths) => {
    await apply(copy);

    for (let run = 0; run < 2; run++)
      expect(await found()).toEqual([["demo", "copied", [...paths]]]);

    for (const path of paths) expect(await read(path, "SKILL.md")).toBe("hello\n");
    for (const path of paths) await rm(at(path), { recursive: true });
    expect(await found()).toEqual([]);
    expect(await recordFiles()).toEqual([]);
  },
);

test.each([
  ["dropped, and the record says it is a copy", false, false],
  ["disabled, and only the lockfile says it is a copy", true, true],
])("removeLeftovers keeps a copy in the canonical directory: %s", async (_, disabled, asLink) => {
  const lock = emptyLock();
  const destination: Destination = { ...PATH_COPY, root: ".niksi/skills" } as Destination;
  await apply(destination, "demo", lock);
  if (asLink) await apply({ ...LINK, agents: [] });
  if (disabled) lock.skills["demo"]!.disabled = true;

  const kept = await found(disabled ? lock : emptyLock());

  expect(await read(".niksi", "skills", "demo", "SKILL.md")).toBe("hello\n");
  expect(kept).toEqual([["demo", "copied", [".niksi/skills/demo"]]]);
});

test("removeLeftovers names every copy when the last write covered fewer agents", async () => {
  await apply(COPIES);
  await apply({ ...COPIES, agents: ["claude"], managed: ["claude"] } as Destination);

  expect(await found()).toEqual([
    ["demo", "copied", [".agents/skills/demo", ".claude/skills/demo"]],
  ]);
});

const localSkill = async (name: string, lock?: Lockfile): Promise<string> => {
  const dir = at("..", `sources-${count}`, name);
  await writeSkill(dir);
  await applySkill(
    {
      name,
      source: "local:/",
      path: dir.slice(1),
      revision: { track: "auto" },
      files: () => Promise.resolve(FILES),
    },
    lock ? { ...LINK, lock } : LINK,
  );
  return dir;
};

test("removeLeftovers keeps a dropped skill whose local source is gone or leads into it", async () => {
  await localSkill("plain");
  await rename(await localSkill("gone"), at("moved"));
  const linked = await localSkill("linked");
  await rm(join(linked, "SKILL.md"));
  await symlink(at(".niksi", "skills", "linked", "SKILL.md"), join(linked, "SKILL.md"));

  expect(await kinds()).toEqual([
    ["gone", "only-copy"],
    ["linked", "only-copy"],
    ["plain", "removed"],
  ]);

  expect(await readFile(join(linked, "SKILL.md"), "utf8")).toBe("hello\n");
  expect(await read(".claude", "skills", "gone", "SKILL.md")).toBe("hello\n");
});

test("removeLeftovers keeps a disabled skill whose local source is gone", async () => {
  const lock = emptyLock();
  await rename(await localSkill("demo", lock), at("moved"));
  lock.skills["demo"]!.disabled = true;

  expect(await kinds(lock)).toEqual([["demo", "only-copy"]]);
});

test("removeLeftovers keeps what a skill that stays needs, in any order", async () => {
  const lock = emptyLock();
  await apply(LINK, "parent");
  lock.skills["scripts"] = {
    source: "https://github.com/acme/skills",
    path: "scripts",
    commit: "a".repeat(40),
    branch: "main",
    track: "auto",
    integrity: integrityOf(FILES),
    copy: true,
    copyPath: ".niksi/skills/parent",
  };
  await apply(LINK, "linked-to");
  await apply(LINK, "also-dropped");
  const files = at(".claude", "skills", "reader");
  await apply({ ...COPIES, agents: ["claude"] } as Destination, "reader", lock);
  await symlink(at(".niksi", "skills", "linked-to", "SKILL.md"), join(files, "ref.md"));

  expect(await found(lock)).toEqual([
    ["also-dropped", "removed"],
    ["linked-to", "needed", ["reader"]],
    ["parent", "needed", ["scripts"]],
  ]);
  expect(await readFile(join(files, "ref.md"), "utf8")).toBe("hello\n");
  expect(await read(".niksi", "skills", "parent", "scripts", "run.sh")).toBe("echo hi\n");
});

test("removeLeftovers keeps what an untracked skill folder of the user links to", async () => {
  await apply(LINK);
  await writeSkill(at(".claude", "skills", "mine"));
  await symlink("../../../.niksi/skills/demo/SKILL.md", at(".claude", "skills", "mine", "ref.md"));

  expect(await found()).toEqual([["demo", "needed", ["mine"]]]);
  expect(await read(".claude", "skills", "mine", "ref.md")).toBe("hello\n");
});

test("a dropped skill stays when a dropped skill that stays links to it", async () => {
  await apply(LINK, "first");
  await apply(LINK, "second");
  await symlink("../second/SKILL.md", at(".niksi", "skills", "first", "ref.md"));

  expect(await found()).toEqual([
    ["first", "edited", expect.any(Array)],
    ["second", "needed", ["first"]],
  ]);
});

test("removeLeftovers names the old link of a skill that became a path copy", async () => {
  await apply({ ...LINK, agents: ["claude"] });
  await apply(PATH_COPY);

  expect(await found()).toEqual([
    ["demo", "copied", ["vendor/demo", ".niksi/skills/demo", ".claude/skills/demo"]],
  ]);
  expect(await read(".claude", "skills", "demo", "SKILL.md")).toBe("hello\n");
});

test.each([
  ["installed packages", "node_modules/left-pad"],
  ["a Git repository", "scripts/.git"],
  ["an empty directory", "output"],
])("removeLeftovers keeps a skill that holds %s, which integrity skips", async (_, extra) => {
  await apply(LINK);
  await mkdir(at(".niksi", "skills", "demo", extra), { recursive: true });
  const moved = spyOn(fsp, "rename");

  expect(await kinds()).toEqual([["demo", "edited"]]);

  expect(moved).not.toHaveBeenCalled();
  expect(existsSync(at(".niksi", "skills", "demo", extra))).toBe(true);
  expect(existsSync(at(".claude", "skills", "demo", "SKILL.md"))).toBe(true);
});

test("a planted record does not delete a canonical copy that niksi did not write", async () => {
  await writeSkill(at(".niksi", "skills", "demo"));
  await plant("demo", {}, [".niksi/skills/demo"]);

  expect(await kinds()).toEqual([["demo", "not-created"]]);

  expect(await read(".niksi", "skills", "demo", "SKILL.md")).toBe("hello\n");
});

test("a proof that claims to be of a link deletes no directory", async () => {
  await apply(LINK);
  await mkdir(at(".niksi", "skills", "demo", "node_modules", "mine"), { recursive: true });
  for (const file of await recordFiles()) {
    const record = JSON.parse(await readFile(file, "utf8"));
    for (const proof of record.written) {
      proof.kind = "link";
      delete proof.integrity;
    }
    await writeFile(file, JSON.stringify(record));
  }

  const kept = await kinds();

  expect(existsSync(at(".niksi", "skills", "demo", "node_modules", "mine"))).toBe(true);
  expect(kept).toEqual([["demo", "edited"]]);
});

test("removeLeftovers keeps a directory that replaced the one niksi wrote", async () => {
  await apply(LINK);
  const dir = at(".niksi", "skills", "demo");
  await rename(dir, at("aside"));
  await writeSkill(dir);

  expect(await kinds()).toEqual([["demo", "not-created"]]);

  expect(await read(".claude", "skills", "demo", "SKILL.md")).toBe("hello\n");
});

test("removeLeftovers names no planted path outside the project", async () => {
  await writeSkill(join(tmp, "victim"));
  await plant("victim", { copy: true, copyPath: ".." }, ["../victim"]);

  expect(await found()).toEqual([]);
});

test("removeLeftovers deletes only links that lead to the skill's own canonical copy", async () => {
  await apply({ ...LINK, agents: ["claude"] });
  await writeSkill(at("mine"));
  await link(at(".agents", "skills", "demo"), "../../mine");
  await link(at(".opencode", "skills", "demo"), "../../.niksi/skills/other");

  expect(await kinds()).toEqual([["demo", "removed"]]);

  expect(await readdir(at(".claude", "skills"))).toEqual([]);
  expect(await read(".agents", "skills", "demo", "SKILL.md")).toBe("hello\n");
  expect(await readlink(at(".opencode", "skills", "demo"))).toBe("../../.niksi/skills/other");
});

test.each([".niksi", ".niksi/skills", ".niksi/skills/demo"])(
  "removeLeftovers deletes nothing through a symlinked %s",
  async (path) => {
    await apply(LINK);
    const elsewhere = join(tmp, `elsewhere-${count}`);
    await rename(at(path), elsewhere);
    await symlink(elsewhere, at(path));

    const kept = await kinds();

    expect(kept.every(([, kind]) => kind !== "removed")).toBe(true);
    expect(await read(".claude", "skills", "demo", "SKILL.md")).toBe("hello\n");
  },
);

test("copies renamed only in case are not named as leftovers", async () => {
  const lock = emptyLock();
  await apply(COPIES, "Demo", lock);
  if (!existsSync(at(".claude", "skills", "demo"))) return;
  await plant("demo", { copy: true });

  expect(await kinds(lock)).toEqual([]);
});

test("a linked skill renamed only in case keeps the link both names share", async () => {
  const lock = emptyLock();
  await apply(LINK, "demo", lock);
  if (!existsSync(at(".claude", "skills", "Demo"))) return;
  lock.skills = { Demo: lock.skills["demo"]! };
  await writeFile(at(".niksi", "skills", "demo", "SKILL.md"), "mine\n");

  expect(await kinds(lock)).toEqual([]);

  expect(await read(".claude", "skills", "Demo", "SKILL.md")).toBe("mine\n");
  expect(await read(".agents", "skills", "Demo", "SKILL.md")).toBe("mine\n");
});

test.skipIf(process.getuid?.() === 0)(
  "a link that can't be removed keeps the skill working, and the next run removes it",
  async () => {
    await apply(LINK, "stuck");
    await apply({ ...LINK, agents: ["claude"] }, "tidy");
    await chmod(at(".agents", "skills"), 0o555);

    const first = await kinds();
    await chmod(at(".agents", "skills"), 0o755);

    expect(first).toEqual([
      ["stuck", "failed"],
      ["tidy", "removed"],
    ]);
    expect(await read(".agents", "skills", "stuck", "SKILL.md")).toBe("hello\n");
    expect(await kinds()).toEqual([["stuck", "removed"]]);
  },
);

test("removeLeftovers keeps an edit that is saved after the inspection", async () => {
  await apply(LINK);
  const edited = at(".niksi", "skills", "demo", "SKILL.md");
  const realRename = fsp.rename;
  spyOn(fsp, "rename").mockImplementation(async (from, to) => {
    if (String(from) === dirname(edited)) await writeFile(edited, "saved late\n");
    return realRename(from, to);
  });

  const kept = await kinds();
  mock.restore();

  expect(await readFile(edited, "utf8")).toBe("saved late\n");
  expect(await read(".claude", "skills", "demo", "SKILL.md")).toBe("saved late\n");
  expect(await read(".agents", "skills", "demo", "SKILL.md")).toBe("saved late\n");
  expect(kept).toEqual([["demo", "edited"]]);
});

test("removeLeftovers puts back what replaced a link after the inspection", async () => {
  await apply({ ...LINK, agents: ["claude"] });
  const path = at(".claude", "skills", "demo");
  const realRename = fsp.rename;
  spyOn(fsp, "rename").mockImplementation(async (from, to) => {
    if (String(from) === path) {
      await rm(path);
      await writeFile(path, "mine\n");
    }
    return realRename(from, to);
  });

  const kept = await found();
  mock.restore();

  expect(await readFile(path, "utf8")).toBe("mine\n");
  expect(await read(".niksi", "skills", "demo", "SKILL.md")).toBe("hello\n");
  expect(kept).toEqual([["demo", "linked", [".claude/skills/demo"]]]);
});

test("removeLeftovers removes a link whose canonical copy is gone", async () => {
  const lock = emptyLock();
  await apply(LINK, "other", lock);
  await apply({ ...LINK, agents: ["claude"] });
  for (const name of ["demo", "other"]) {
    await rm(at(".niksi", "skills", name), { recursive: true });
  }

  expect(await kinds(lock)).toEqual([["demo", "removed"]]);

  expect(await readdir(at(".claude", "skills"))).toEqual(["other"]);
});

test("removeLeftovers restores nothing over a directory that took the place", async () => {
  await apply(LINK);
  const canonical = at(".niksi", "skills", "demo");
  const realRename = fsp.rename;
  spyOn(fsp, "rename").mockImplementation(async (from, to) => {
    if (String(from) === at(".agents", "skills", "demo")) {
      await mkdir(canonical);
      throw new Error("injected");
    }
    return realRename(from, to);
  });

  const [leftover] = await removeLeftovers("project", emptyLock());
  mock.restore();

  expect(await readdir(canonical)).toEqual([]);
  const { message } = (leftover as { error: Error }).error;
  const [, recovery] = /previous files are in (\S+?)\. Move/u.exec(message)!;
  expect(await readFile(join(recovery!.replace("~", tmp), "SKILL.md"), "utf8")).toBe("hello\n");
  expect((await found())[0]!.slice(0, 2)).toEqual(["demo", "interrupted"]);
});

test.each([
  ["directly", ".agents/skills/demo", "../../.niksi/skills/demo"],
  ["through niksi's own link", ".agents/skills/demo", "../../.claude/skills/demo"],
  ["into it", ".agents/skills/scripts", "../../.niksi/skills/demo/scripts"],
  ["under another name", ".claude/skills/mine", "../../.niksi/skills/demo"],
  ["in another case", ".agents/skills/demo", "../../.niksi/skills/Demo"],
])("a link of the user that leads %s keeps the skill", async (_, path, target) => {
  await apply({ ...LINK, agents: ["claude"] });
  await link(at(path), target);
  if (!existsSync(at(path))) return;

  const kept = await found();

  expect(existsSync(at(path))).toBe(true);
  expect(await read(".claude", "skills", "demo", "SKILL.md")).toBe("hello\n");
  expect(kept).toEqual([["demo", "linked", [path]]]);

  await rm(at(path));
  expect(await kinds()).toEqual([["demo", "removed"]]);
});

test("a link that the user made again stays the user's after the next install", async () => {
  await apply({ ...LINK, agents: ["claude"] });
  await rename(at(".claude", "skills", "demo"), at("aside"));
  await link(at(".claude", "skills", "demo"), "../../.niksi/skills/demo");
  await apply({ ...LINK, agents: ["claude"] });

  expect(await found()).toEqual([["demo", "linked", [".claude/skills/demo"]]]);
  expect(await read(".claude", "skills", "demo", "SKILL.md")).toBe("hello\n");
});

test("a global link of the user keeps a project skill", async () => {
  await apply({ ...LINK, agents: ["claude"] });
  const mine = await link(
    join(process.env.CLAUDE_HOME!, "skills", "demo"),
    at(".niksi", "skills", "demo"),
  );

  expect(await found()).toEqual([["demo", "linked", [mine]]]);
  expect(await readFile(join(mine, "SKILL.md"), "utf8")).toBe("hello\n");
});

test("removeLeftovers keeps a dangling link that only a copied record claims", async () => {
  await apply(LINK);
  const other = join(tmp, `copied-${count}`);
  await mkdir(join(other, ".git"), { recursive: true });
  await cp(at(".niksi"), join(other, ".niksi"), { recursive: true });
  await rm(join(other, ".niksi", "skills"), { recursive: true });
  const dangling = join(other, ".claude", "skills", "demo");
  await link(dangling, "../../.niksi/skills/demo");
  process.chdir(other);

  expect(await kinds()).toEqual([["demo", "linked"]]);

  expect(await readlink(dangling)).toBe("../../.niksi/skills/demo");
});

test("a skills directory that is a dangling link does not stop the cleanup", async () => {
  await apply({ ...LINK, agents: ["claude"] });
  await link(at(".agents", "skills"), "../gone");

  expect(await kinds()).toEqual([["demo", "removed"]]);
});

test("two agent directories that are one place hold one link", async () => {
  await mkdir(at(".claude", "skills"), { recursive: true });
  await link(at(".agents", "skills"), "../.claude/skills");
  await apply(LINK);

  expect(await kinds()).toEqual([["demo", "removed"]]);

  expect(await readdir(at(".claude", "skills"))).toEqual([]);
});

test("removeLeftovers keeps a directory that got the inode number of the one niksi wrote", async () => {
  await apply(LINK);
  const dir = at(".niksi", "skills", "demo");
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

test.each(["project", "global"] as const)(
  "removeLeftovers keeps a skill that holds the source of another %s skill",
  async (scope) => {
    await apply(LINK);
    const source = scope === "project" ? "local:./.niksi/skills/demo" : `local:${at(".niksi")}`;
    const path = scope === "project" ? "scripts" : "skills/demo/scripts";
    const loaded = await loadLock(scope);
    loaded.lock.skills["inner"] = { source, path, integrity: integrityOf(FILES), track: "auto" };
    await writeLock(loaded);

    const kept = await found(scope === "project" ? loaded.lock : emptyLock());
    await rm(loaded.file);

    expect(existsSync(at(".niksi", "skills", "demo", "scripts", "run.sh"))).toBe(true);
    const inner = scope === "project" ? "inner" : "inner (global)";
    expect(kept).toEqual([["demo", "needed", [inner]]]);
  },
);

test("removeLeftovers names files that an interrupted run moved, and keeps the record", async () => {
  await apply(LINK);
  const work = at(".niksi", "skills", ".demo.niksi-aB3xYz");
  await mkdir(work);
  await rename(at(".niksi", "skills", "demo"), join(work, "old"));
  await writeFile(join(work, "old", "SKILL.md"), "saved late\n");

  for (let run = 0; run < 2; run++) {
    expect(await found()).toEqual([
      ["demo", "interrupted", [".niksi/skills/.demo.niksi-aB3xYz/old"]],
    ]);
  }

  expect(await readFile(join(work, "old", "SKILL.md"), "utf8")).toBe("saved late\n");
  expect((await lstat(at(".claude", "skills", "demo"))).isSymbolicLink()).toBe(true);
  await rm(work, { recursive: true });
  expect(await kinds()).toEqual([["demo", "removed"]]);
});

test("the global scope leaves a project record alone in a folder that both scopes share", async () => {
  process.env.HOME = root;
  process.env.NIKSI_HOME = at(".niksi");
  try {
    await apply(PATH_COPY, "exported");
    await apply({ ...LINK, agents: ["opencode"] }, "linked");
    const before = await Promise.all((await recordFiles()).map((file) => readFile(file, "utf8")));

    const global = await removeLeftovers("global", emptyLock());

    expect(await read("vendor", "exported", "SKILL.md")).toBe("hello\n");
    expect(await read(".opencode", "skills", "linked", "SKILL.md")).toBe("hello\n");
    expect(global).toEqual([]);
    expect(await Promise.all((await recordFiles()).map((file) => readFile(file, "utf8")))).toEqual(
      before,
    );
  } finally {
    process.env.HOME = tmp;
    process.env.NIKSI_HOME = join(tmp, "niksi-home");
  }
});

test("removeLeftovers knows every skill of parallel writers, and none that one removed", async () => {
  const names = ["alpha", "bravo", "charlie", "delta"];
  const gone = ["echo", "foxtrot"];
  const agents = ["claude" as const, "universal" as const];
  for (const name of gone) await apply(LINK, name);
  await Promise.all([
    ...names.map((name) => apply(LINK, name)),
    ...gone.map((name) =>
      removeInstalledSkill(name, "project", { kind: "link", agents, occupied: agents }),
    ),
  ]);

  const records = await Promise.all((await recordFiles()).map((file) => readFile(file, "utf8")));
  expect(records.join("\n")).not.toMatch(/echo|foxtrot/u);
  expect(await kinds()).toEqual(names.map((name) => [name, "removed"]));

  expect(await readdir(at(".claude", "skills"))).toEqual([]);
});
