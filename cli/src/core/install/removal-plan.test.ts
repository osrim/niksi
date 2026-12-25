import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { captureEnv } from "../../test-env.ts";
import { lockPath, type Scope } from "../paths.ts";
import { locationOf, removeInstalledSkill, type InstalledSkill } from "./destination.ts";
import { emptyLock, writeLock } from "./lockfile.ts";
import { planRemoval, type Outcome } from "./removal-plan.ts";

const restoreEnv = captureEnv("HOME", "NIKSI_HOME", "CLAUDE_HOME", "XDG_CONFIG_HOME");
const cwd = process.cwd();
let tmp: string;
let root: string;
let runs = 0;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-removal-plan-test-")));
});

beforeEach(() => fresh());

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

afterEach(() => process.chdir(cwd));

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const base = (scope: Scope): string => join(root, scope === "project" ? "project" : "home");
const claude = (scope: Scope, ...path: string[]): string =>
  join(base(scope), ".claude", "skills", ...path);
const outside = (...path: string[]): string => join(root, "outside", ...path);

const write = async (file: string, text = `${file}\n`): Promise<void> => {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
};

const link = async (target: string, path: string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await symlink(target, path);
};

const copied = (name: string, source: string, agent: "claude" | "universal" = "claude") =>
  ({
    name,
    ...(source.startsWith("https:")
      ? { source, path: name }
      : { source: "local:/", path: source.slice(1) }),
    integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    track: "auto",
    copy: true,
    agents: [agent],
  }) satisfies InstalledSkill;

const GIT = "https://github.com/o/r";
const NAMES = ["achild", "msibling", "zparent"];

interface Layout {
  make: (scope: Scope) => Promise<InstalledSkill[]>;
  // What removing all three without a purge deletes.
  deleted: string[];
}

const skillsAt = async (scope: Scope, ...names: string[]): Promise<void> => {
  for (const name of names) await write(claude(scope, name, "SKILL.md"));
};

// Every skill of the universal agent lies inside `zparent`.
const nestUniversal = (scope: Scope): Promise<void> =>
  link(claude(scope, "zparent"), join(base(scope), ".agents", "skills"));

const LAYOUTS: Record<string, Layout> = {
  "folders side by side": {
    make: async (scope) => {
      await skillsAt(scope, ...NAMES);
      await write(outside("achild", "SKILL.md"));
      return [copied("achild", outside("achild")), copied("msibling", GIT), copied("zparent", GIT)];
    },
    deleted: NAMES,
  },
  "a source inside another folder": {
    make: async (scope) => {
      await skillsAt(scope, ...NAMES);
      await write(claude(scope, "zparent", "mine", "SKILL.md"));
      return [
        copied("achild", claude(scope, "zparent", "mine")),
        copied("msibling", GIT),
        copied("zparent", GIT),
      ];
    },
    deleted: ["achild", "msibling"],
  },
  "an only copy inside another folder, which a third skill links into": {
    make: async (scope) => {
      await skillsAt(scope, "msibling", "zparent");
      await nestUniversal(scope);
      await write(claude(scope, "zparent", "achild", "SKILL.md"));
      await link("../zparent/SKILL.md", claude(scope, "msibling", "also.md"));
      return [
        copied("achild", outside("gone"), "universal"),
        copied("msibling", GIT),
        copied("zparent", GIT),
      ];
    },
    deleted: ["msibling"],
  },
  "a copy that can go inside another that can go, linked in both directions": {
    make: async (scope) => {
      await skillsAt(scope, "msibling", "zparent");
      await nestUniversal(scope);
      await write(claude(scope, "zparent", "achild", "SKILL.md"));
      await link("..", claude(scope, "zparent", "achild", "up"));
      await link("achild/SKILL.md", claude(scope, "zparent", "down.md"));
      return [copied("achild", GIT, "universal"), copied("msibling", GIT), copied("zparent", GIT)];
    },
    deleted: NAMES,
  },
  "a chain of links from an only copy": {
    make: async (scope) => {
      await skillsAt(scope, ...NAMES);
      await link("../msibling", claude(scope, "achild", "shared"));
      await link("../zparent/SKILL.md", claude(scope, "msibling", "parent.md"));
      return [
        copied("achild", claude(scope, "achild")),
        copied("msibling", GIT),
        copied("zparent", GIT),
      ];
    },
    deleted: [],
  },
  "a source whose files lead into the copies": {
    make: async (scope) => {
      await skillsAt(scope, ...NAMES);
      await link(claude(scope, "achild", "SKILL.md"), outside("achild", "SKILL.md"));
      await write(outside("msibling", "SKILL.md"));
      await link(claude(scope, "zparent"), outside("msibling", "refs"));
      return [
        copied("achild", outside("achild")),
        copied("msibling", outside("msibling")),
        copied("zparent", GIT),
      ];
    },
    deleted: ["msibling"],
  },
};

const permutations = (names: string[]): string[][] =>
  names.length < 2
    ? [names]
    : names.flatMap((first) =>
        permutations(names.filter((name) => name !== first)).map((rest) => [first].concat(rest)),
      );

const SUBSETS = [1, 2, 3, 4, 5, 6, 7].map((bits) => NAMES.filter((_, i) => (bits >> i) & 1));

// Every file a skill shows, read through its links, by path. Nothing here uses the planner.
const readable = async (dir: string, without: string[]): Promise<Map<string, string>> => {
  const files = new Map<string, string>();
  const visit = async (path: string, depth: number): Promise<void> => {
    if (without.includes(path) || depth > 4) return;
    const info = await stat(path).catch(() => undefined);
    if (info?.isFile()) files.set(path, await readFile(path, "utf8"));
    if (!info?.isDirectory()) return;
    for (const entry of await readdir(path)) {
      const next = join(path, entry);
      // A link up to the skills around it is not a file of the skill.
      const upward = (await lstat(next)).isSymbolicLink() && dir.startsWith(await realpath(next));
      if (!upward) await visit(next, depth + 1);
    }
  };
  await visit(dir, 0);
  return files;
};

const folderOf = (scope: Scope, { agents, name }: InstalledSkill): string =>
  agents?.[0] === "universal" ? claude(scope, "zparent", name) : claude(scope, name);

interface Ran {
  outcomes: Record<string, Outcome["kind"]>;
}

const runAndCheck = async (
  { make }: Layout,
  { scope, order, purge }: { scope: Scope; order: string[]; purge: boolean },
): Promise<Ran> => {
  await fresh();
  const skills = await make(scope);
  const plan = await planRemoval({ skills, scope, selected: order, purged: purge ? order : [] });
  const folders = skills.map((skill) => folderOf(scope, skill));
  const isDeleted = (name: string): boolean => plan.get(name)?.kind === "delete";
  const before = new Map<string, string>();
  for (const [index, { name, source, path }] of skills.entries()) {
    const kept = plan.get(name)?.kind === "keep";
    const others = kept ? [] : folders.filter((_, i) => i !== index && isDeleted(skills[i]!.name));
    if (!isDeleted(name)) {
      for (const [file, text] of await readable(folders[index]!, others)) before.set(file, text);
    }
    if (source === "local:/" && !(purge && isDeleted(name))) {
      for (const [file, text] of await readable(`/${path}`, [])) before.set(file, text);
    }
  }
  for (const name of order.filter(isDeleted)) {
    const skill = skills.find((one) => one.name === name)!;
    await removeInstalledSkill(name, scope, await locationOf(skill, scope));
  }
  const after = await Promise.all([...before.keys()].map((file) => readFile(file, "utf8")));
  expect(after).toEqual([...before.values()]);
  return {
    outcomes: Object.fromEntries([...plan].map(([name, { kind }]) => [name, kind]).toSorted()),
  };
};

describe.each(["project", "global"] as const)("%s scope", (scope) => {
  test.each(Object.entries(LAYOUTS))(
    "%s: every order of every selection keeps what must stay",
    async (_, layout) => {
      for (const names of SUBSETS) {
        for (const purge of [false, true]) {
          const seen = new Set<string>();
          for (const order of permutations(names)) {
            const { outcomes } = await runAndCheck(layout, { scope, order, purge });
            seen.add(JSON.stringify(outcomes));
            const deleted = Object.keys(outcomes).filter((name) => outcomes[name] === "delete");
            if (names.length === 3) expect(deleted).toEqual(purge ? NAMES : layout.deleted);
            if (purge) expect(Object.values(outcomes)).not.toContain("keep");
            else expect(Object.values(outcomes)).not.toContain("refuse");
          }
          expect(seen.size).toBe(1);
        }
      }
    },
  );
});

test("a skill of the other scope keeps a folder that it reads", async () => {
  await skillsAt("global", "zparent");
  await write(claude("global", "zparent", "mine", "SKILL.md"));
  await skillsAt("project", "achild");
  const { name, ...reader } = copied("achild", claude("global", "zparent", "mine"));
  const lock = { ...emptyLock(), skills: { [name]: reader } };
  await writeLock({ file: lockPath("project"), lock });

  const plan = await planRemoval({
    skills: [copied("zparent", GIT)],
    scope: "global",
    selected: ["zparent"],
  });

  expect(plan.get("zparent")).toMatchObject({
    kind: "keep",
    onlyCopy: false,
    neededBy: [{ name: "achild", scope: "project" }],
  });
});

test("a skill at the project root needs neither the copies nor the links in the project", async () => {
  await write(join(root, "project", "SKILL.md"));
  await skillsAt("project", "achild", "zparent");
  const plan = await planRemoval({
    skills: [copied("achild", join(root, "project")), copied("zparent", GIT)],
    scope: "project",
    selected: ["achild", "zparent"],
  });
  expect([...plan.values()].map(({ kind }) => kind)).toEqual(["delete", "delete"]);
});

test("a disabled skill has no folder to lose, and its source still counts", async () => {
  await skillsAt("project", "zparent");
  await write(claude("project", "zparent", "mine", "SKILL.md"));
  const disabled = { ...copied("achild", claude("project", "zparent", "mine")), disabled: true };
  const skills = [disabled, copied("zparent", GIT)] as InstalledSkill[];
  const plan = await planRemoval({ skills, scope: "project", selected: ["achild", "zparent"] });
  expect(plan.get("achild")).toMatchObject({ kind: "delete", folders: [] });
  expect(plan.get("zparent")).toMatchObject({ kind: "keep", neededBy: [{ name: "achild" }] });
});

test("a skill stays when the user chose to keep it, even with another source", async () => {
  await skillsAt("project", "achild");
  const plan = await planRemoval({
    skills: [copied("achild", GIT)],
    scope: "project",
    selected: ["achild"],
    spared: ["achild"],
  });
  expect(plan.get("achild")!.kind).toBe("keep");
});

test("an untracked folder of the user counts, also under the name of a selected skill", async () => {
  await skillsAt("project", "zparent");
  await write(claude("project", "zparent", "extra.md"));
  const mine = join(root, "project", ".agents", "skills", "zparent");
  await write(join(mine, "SKILL.md"));
  const removal = { skills: [copied("zparent", GIT)], scope: "project" as const };
  expect((await planRemoval({ ...removal, selected: ["zparent"] })).get("zparent")!.kind).toBe(
    "delete",
  );

  await link("../../../.claude/skills/zparent/extra.md", join(mine, "extra.md"));
  expect((await planRemoval({ ...removal, selected: ["zparent"] })).get("zparent")).toMatchObject({
    kind: "keep",
    neededBy: [{ name: "zparent", scope: "project" }],
  });
});
