import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureEnv } from "../test-env.ts";
import { goneSkills, removeCommand } from "./gone.ts";
import type { LockEntry } from "./install/lockfile.ts";
import { sourceFor, type Source } from "./source/index.ts";

const restoreEnv = captureEnv("HOME", "NIKSI_HOME", "XDG_DATA_HOME");
const cwd = process.cwd();
let project: string;

beforeAll(async () => {
  project = await realpath(await mkdtemp(join(tmpdir(), "niksi-gone-unit-")));
  process.env.HOME = join(project, "home");
  process.env.NIKSI_HOME = join(project, "niksi-home");
  process.env.XDG_DATA_HOME = join(project, "data");
  await mkdir(join(project, ".git"));
  await mkdir(join(project, "docs"));
  process.chdir(project);
});

afterAll(async () => {
  process.chdir(cwd);
  restoreEnv();
  await rm(project, { recursive: true, force: true });
});

// The source finds a skill with the name at each of these paths.
const sourceWith = (id: string, paths: string[]): Source =>
  Object.create(sourceFor(id), {
    resolve: { value: () => Promise.resolve({ track: "auto" }) },
    discover: { value: () => Promise.resolve(paths.map((path) => ({ name: "tdd", path }))) },
  }) as Source;

const describeGone = async (
  entry: Partial<LockEntry>,
  paths: string[],
  scope: "project" | "global" = "project",
) => {
  const skill = {
    name: "tdd",
    source: "https://github.com/o/r",
    path: "skills/tdd",
    integrity: "sha256-x",
    track: "auto" as const,
    ...entry,
  };
  const source = sourceWith(skill.source, paths);
  const upstream = { track: skill.track, pinnedAs: "v2" };
  const verdict = { kind: "gone" as const, skill, source, upstream, ahead: 0 };
  return (await goneSkills([verdict], [skill], scope)).get("tdd")!;
};

test("the remove command names the scope, and quotes a name that looks like an option", () => {
  expect(removeCommand("tdd", "project")).toBe("nik remove tdd -p");
  expect(removeCommand("-tdd", "global")).toBe("nik remove -g -- -tdd");
});

test("a skill with no namesake has a remove command and no add command", async () => {
  expect(await describeGone({}, [], "global")).toEqual({
    name: "tdd",
    path: "skills/tdd",
    namesakes: [],
    removal: "delete",
    remove: "nik remove tdd -g",
    adds: [],
  });
});

test.each<[string, Partial<LockEntry>, string[], string]>([
  ["GitHub", {}, ["ops/tdd"], "nik add o/r ops/tdd -p"],
  ["the repository root", {}, [""], "nik add o/r -p"],
  ["a space in the path", {}, ["my ops/tdd"], "nik add o/r 'my ops/tdd' -p"],
  ["a leading dash", {}, ["-ops/tdd"], "nik add o/r -p -- -ops/tdd"],
  ["a pin", { track: "pin" }, ["ops/tdd"], "nik add o/r@v2 ops/tdd -p"],
  [
    "GitLab",
    { source: "https://gitlab.com/o/r" },
    ["ops/tdd"],
    "nik add https://gitlab.com/o/r ops/tdd -p",
  ],
  [
    "SSH with a pin",
    { source: "git@example.com:o/r.git", track: "pin" },
    ["ops/tdd"],
    "nik add git@example.com:o/r.git@v2 ops/tdd -p",
  ],
  [
    "a link with agents",
    { agents: ["claude", "universal"] },
    ["ops/tdd"],
    "nik add o/r ops/tdd --agent claude,universal -p",
  ],
  [
    "a path copy",
    { copy: true, copyPath: "published" },
    ["ops/tdd"],
    "nik add o/r ops/tdd --copy --path published -p",
  ],
  [
    "a local source outside the project",
    { source: "local:/", root: "srv/team" },
    ["srv/team/ops/tdd"],
    "nik add /srv/team ops/tdd -p",
  ],
])("the add command for %s", async (_label, entry, paths, command) => {
  expect((await describeGone(entry, paths)).adds).toEqual([command]);
});

const localAdds = async (): Promise<string[]> =>
  (await describeGone({ source: "local:.", root: "team" }, ["team/ops/tdd"])).adds;

test("a local source inside the project is relative to the current directory", async () => {
  expect(await localAdds()).toEqual(["nik add ./team ops/tdd -p"]);
  process.chdir(join(project, "docs"));
  try {
    expect(await localAdds()).toEqual(["nik add ../team ops/tdd -p"]);
  } finally {
    process.chdir(project);
  }
});

test.each<[string, Partial<LockEntry>, string]>([
  ["a control character in the path", {}, "ops\u001B/tdd"],
  [
    "a source that add reads as a page of the repository",
    { source: "https://x.com/o/r/tree/a" },
    "ops/tdd",
  ],
  [
    "a local directory that add reads as a ref",
    { source: "local:/", root: "srv/a@b" },
    "srv/a@b/ops/tdd",
  ],
])("no command is offered for %s, because it would not work", async (_label, entry, path) => {
  expect(await describeGone(entry, [path])).toMatchObject({ namesakes: [path], adds: [] });
});
