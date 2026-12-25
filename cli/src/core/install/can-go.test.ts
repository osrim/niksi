import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { captureEnv } from "../../test-env.ts";
import type { Scope } from "../paths.ts";
import { readDirFiles } from "../skill/files.ts";
import { integrityOf } from "../skill/integrity.ts";
import { canGo, foldersOf, innermostFirst, type Verdict } from "./can-go.ts";
import { locationOf, removeInstalledSkill, type InstalledSkill } from "./destination.ts";
import { materialize } from "./store.ts";

const restoreEnv = captureEnv("HOME", "NIKSI_HOME", "CLAUDE_HOME", "XDG_CONFIG_HOME");
const cwd = process.cwd();
let tmp: string;
let root: string;
let runs = 0;

const fresh = async (): Promise<void> => {
  root = join(tmp, String(runs++));
  process.env.HOME = join(root, "home");
  process.env.NIKSI_HOME = join(root, "data");
  process.env.XDG_CONFIG_HOME = join(root, "config");
  delete process.env.CLAUDE_HOME;
  await mkdir(join(root, "project", ".git"), { recursive: true });
  await mkdir(join(root, "home"));
  process.chdir(join(root, "project"));
};

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-can-go-test-")));
});

beforeEach(fresh);

afterEach(() => process.chdir(cwd));

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const base = (scope: Scope): string => join(root, scope === "project" ? "project" : "home");
const claude = (scope: Scope, ...path: string[]): string =>
  join(base(scope), ".claude", "skills", ...path);
const outside = (...path: string[]): string => join(root, "outside", ...path);

const write = async (file: string, text: string): Promise<void> => {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
};

const link = async (target: string, path: string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await symlink(target, path);
};

const GIT = "https://github.com/o/r";
const NAMES = ["achild", "msibling", "zparent"];

// Installs what is in `dir` now, as the entry of an agent copy records it.
const recorded = async (
  name: string,
  source: string,
  dir: string,
  agent: "claude" | "universal" = "claude",
): Promise<InstalledSkill> => {
  const files = await readDirFiles(dir);
  const from =
    source === GIT ? { source, path: name } : { source: "local:/", path: source.slice(1) };
  await materialize(from.source, name, files);
  const entry = { name, ...from, integrity: integrityOf(files) };
  return { ...entry, track: "auto", copy: true, agents: [agent] };
};

const shipped = async (
  scope: Scope,
  name: string,
  source = GIT,
  dir = claude(scope, name),
): Promise<InstalledSkill> => {
  await write(join(dir, "SKILL.md"), `${name} as shipped\n`);
  return recorded(name, source, dir, dir === claude(scope, name) ? "claude" : "universal");
};

// Every skill of the universal agent lies inside `zparent`.
const nestUniversal = (scope: Scope): Promise<void> =>
  link(claude(scope, "zparent"), join(base(scope), ".agents", "skills"));

interface Layout {
  make: (scope: Scope) => Promise<{ skills: InstalledSkill[]; mine: string[] }>;
  // What removing all three takes away, without and with a purge.
  gone: string[];
  purged: string[];
}

const LAYOUTS: Record<string, Layout> = {
  "folders side by side": {
    make: async (scope) => {
      await write(outside("achild", "SKILL.md"), "achild as shipped\n");
      const skills = [
        await shipped(scope, "achild", outside("achild")),
        await shipped(scope, "msibling"),
        await shipped(scope, "zparent"),
      ];
      return { skills, mine: [outside("achild", "SKILL.md")] };
    },
    gone: NAMES,
    purged: NAMES,
  },
  "a source that its author wrote inside another folder, and changed since": {
    make: async (scope) => {
      const parent = await shipped(scope, "zparent");
      const source = claude(scope, "zparent", "mine");
      await write(join(source, "SKILL.md"), "achild as shipped\n");
      const skills = [
        await shipped(scope, "achild", source),
        await shipped(scope, "msibling"),
        parent,
      ];
      await appendFile(join(source, "SKILL.md"), "newer\n");
      return { skills, mine: [join(source, "SKILL.md")] };
    },
    gone: ["achild", "msibling"],
    purged: ["achild", "msibling"],
  },
  "an edited only copy inside another folder": {
    make: async (scope) => {
      const parent = await shipped(scope, "zparent");
      await nestUniversal(scope);
      const dir = claude(scope, "zparent", "achild");
      const child = await shipped(scope, "achild", outside("gone"), dir);
      await appendFile(join(dir, "SKILL.md"), "mine\n");
      return {
        skills: [child, await shipped(scope, "msibling"), parent],
        mine: [join(dir, "SKILL.md")],
      };
    },
    gone: ["msibling"],
    purged: NAMES,
  },
  "a copy that can go inside another that can go": {
    make: async (scope) => {
      const parent = await shipped(scope, "zparent");
      await nestUniversal(scope);
      const child = await shipped(scope, "achild", GIT, claude(scope, "zparent", "achild"));
      return { skills: [child, await shipped(scope, "msibling"), parent], mine: [] };
    },
    gone: NAMES,
    purged: NAMES,
  },
  "two sources that lead into the copies, one of them through the other": {
    make: async (scope) => {
      const skills = [
        await shipped(scope, "achild", outside("achild")),
        await shipped(scope, "msibling", outside("msibling")),
        await shipped(scope, "zparent"),
      ];
      await link(claude(scope, "achild", "SKILL.md"), outside("achild", "SKILL.md"));
      await link(claude(scope, "achild"), outside("elsewhere"));
      await link(claude(scope, "msibling", "SKILL.md"), outside("msibling", "SKILL.md"));
      return { skills, mine: [outside("achild", "SKILL.md"), outside("msibling", "SKILL.md")] };
    },
    gone: ["zparent"],
    purged: NAMES,
  },
};

const permutations = (names: string[]): string[][] =>
  names.length < 2
    ? [names]
    : names.flatMap((first) =>
        permutations(names.filter((name) => name !== first)).map((rest) => [first].concat(rest)),
      );

const SUBSETS = [1, 2, 3, 4, 5, 6, 7].map((bits) => NAMES.filter((_, i) => (bits >> i) & 1));

// Deletes as `remove` does, each folder judged when its turn comes.
const runOver = async (
  skills: InstalledSkill[],
  order: string[],
  { scope, purged }: { scope: Scope; purged: boolean },
): Promise<string[]> => {
  const chosen = order.map((name) => skills.find((skill) => skill.name === name)!);
  const gone: string[] = [];
  for (const skill of await innermostFirst(chosen, scope)) {
    const folders = await foldersOf(skill, scope);
    if ((await canGo(skill, { scope, folders, purged })).kind !== "goes") continue;
    await removeInstalledSkill(skill.name, scope, await locationOf(skill, scope));
    gone.push(skill.name);
  }
  return gone.toSorted();
};

describe.each(["project", "global"] as const)("%s scope", (scope) => {
  test.each(Object.entries(LAYOUTS))("%s: no order loses a file", async (_, layout) => {
    for (const names of SUBSETS) {
      for (const purged of [false, true]) {
        const seen = new Set<string>();
        for (const order of permutations(names)) {
          await fresh();
          const { skills, mine } = await layout.make(scope);
          const before = await Promise.all(mine.map((file) => readFile(file, "utf8")));

          const gone = await runOver(skills, order, { scope, purged });

          if (!purged) {
            expect(await Promise.all(mine.map((file) => readFile(file, "utf8")))).toEqual(before);
          }
          if (names.length === 3) expect(gone).toEqual(purged ? layout.purged : layout.gone);
          seen.add(gone.join());
        }
        expect(seen.size).toBe(1);
      }
    }
  });
});

const judge = async (skill: InstalledSkill, purged = false): Promise<Verdict> =>
  canGo(skill, { scope: "project", folders: await foldersOf(skill, "project"), purged });

test("a local source counts, changed or not, while it has files of its own", async () => {
  const source = outside("achild");
  await write(join(source, "SKILL.md"), "achild as shipped\n");
  const skill = await shipped("project", "achild", source);
  const folders = [claude("project", "achild")];
  const only = { kind: "only-copy", folders } as const;
  expect(await judge(skill)).toEqual({ kind: "goes" });

  await write(join(source, "more.md"), "more in the source\n");
  expect(await judge(skill)).toEqual({ kind: "goes" });

  await writeFile(join(source, "SKILL.md"), "newer\n");
  expect(await judge(skill)).toEqual({ kind: "goes" });
  await appendFile(join(folders[0]!, "SKILL.md"), "an ordinary edit\n");
  expect(await judge(skill)).toEqual({ kind: "goes" });

  await rm(join(source, "SKILL.md"));
  await mkdir(join(source, "SKILL.md"));
  expect(await judge(skill)).toEqual(only);
  await rm(source, { recursive: true });
  await symlink(folders[0]!, source);
  expect(await judge(skill)).toEqual(only);
  await rm(source);
  expect(await judge(skill)).toEqual(only);
  expect(await judge(skill, true)).toEqual({ kind: "goes" });
});

test("a skill at the project root holds what is installed below it", async () => {
  await write(join(root, "project", "SKILL.md"), "achild as shipped\n");
  const skill = await shipped("project", "achild", join(root, "project"));
  await link(claude("project", "achild"), join(root, "project", ".agents", "skills", "achild"));
  expect(await judge(skill)).toEqual({ kind: "goes" });
});

test.each(["sub", "node_modules/pkg", ".git/hooks"])(
  "a skill that someone put in %s holds the folder, and one that was shipped does not",
  async (where) => {
    const dir = claude("project", "zparent");
    await write(join(dir, "shipped", "SKILL.md"), "shipped below\n");
    const skill = await shipped("project", "zparent");
    await appendFile(join(dir, "shipped", "SKILL.md"), "an ordinary edit\n");
    expect(await judge(skill, true)).toEqual({ kind: "goes" });

    await write(join(dir, where, "SKILL.md"), "mine\n");
    for (const purged of [false, true]) {
      expect(await judge(skill, purged)).toEqual({
        kind: "holds-skill",
        folders: [dir],
        inside: join(dir, where),
      });
    }
  },
);

test("one copy that must stay keeps every copy, and a link counts as none", async () => {
  const mine = claude("project", "notes");
  const other = join(root, "project", ".agents", "skills", "notes");
  await write(join(mine, "SKILL.md"), "notes as shipped\n");
  await write(join(other, "SKILL.md"), "notes as shipped\n");
  const skill = { ...(await recorded("notes", mine, mine)), agents: ["claude", "universal"] };
  const both = skill as InstalledSkill;
  expect(await judge(both)).toMatchObject({ kind: "only-copy", folders: [mine, other] });

  await mkdir(outside(), { recursive: true });
  await rename(mine, outside("moved"));
  await symlink(other, mine);
  expect(await foldersOf(both, "project")).toEqual([other]);
  expect(existsSync(join(mine, "SKILL.md"))).toBe(true);
});
