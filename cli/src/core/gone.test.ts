import { expect, test } from "bun:test";
import { join } from "node:path";
import { goneSkill, removeCommand } from "./gone.ts";
import type { LockEntry } from "./install/lockfile.ts";
import { projectRoot } from "./paths.ts";
import { sourceFor } from "./source/index.ts";
import type { Namesakes } from "./source/namesakes.ts";
import type { GoneVerdict } from "./source/upstream.ts";

const gone = (entry: Partial<LockEntry>, namesakes: Namesakes): GoneVerdict => {
  const skill = {
    name: "tdd",
    source: "https://github.com/o/r",
    path: "skills/tdd",
    integrity: "sha256-x",
    track: "auto" as const,
    ...entry,
  };
  return {
    kind: "gone",
    skill,
    source: sourceFor(skill.source),
    upstream: { track: "auto" },
    ahead: 0,
    namesakes,
  };
};

const addsOf = (entry: Partial<LockEntry>, namesakes: Namesakes): string[] =>
  goneSkill(gone(entry, namesakes), "project").replacements.map(({ add }) => add);

test("the remove command names the scope, and quotes a name that looks like an option", () => {
  expect(removeCommand("tdd", "project")).toBe("nik remove tdd -p");
  expect(removeCommand("-tdd", "global")).toBe("nik remove -g -- -tdd");
});

test("a skill with no namesake has a remove command and no replacement", () => {
  expect(goneSkill(gone({}, { paths: [] }), "global")).toEqual({
    name: "tdd",
    path: "skills/tdd",
    remove: "nik remove tdd -g",
    replacements: [],
  });
});

test.each<[string, Partial<LockEntry>, Namesakes, string]>([
  ["GitHub", {}, { paths: ["ops/tdd"] }, "nik add o/r ops/tdd -p"],
  ["the repository root", {}, { paths: [""] }, "nik add o/r -p"],
  ["a space in the path", {}, { paths: ["my ops/tdd"] }, "nik add o/r 'my ops/tdd' -p"],
  ["a leading dash", {}, { paths: ["-ops/tdd"] }, "nik add o/r -p -- -ops/tdd"],
  ["a pin", { track: "pin" }, { paths: ["ops/tdd"], ref: "v2" }, "nik add o/r@v2 ops/tdd -p"],
  [
    "GitLab",
    { source: "https://gitlab.com/o/r" },
    { paths: ["ops/tdd"] },
    "nik add https://gitlab.com/o/r ops/tdd -p",
  ],
  [
    "SSH with a pin",
    { source: "git@example.com:o/r.git" },
    { paths: ["ops/tdd"], ref: "v2" },
    "nik add git@example.com:o/r.git@v2 ops/tdd -p",
  ],
  [
    "a link with agents",
    { agents: ["claude", "universal"] },
    { paths: ["ops/tdd"] },
    "nik add o/r ops/tdd --agent claude,universal -p",
  ],
  [
    "a path copy",
    { copy: true, copyPath: "published" },
    { paths: ["ops/tdd"] },
    "nik add o/r ops/tdd --copy --path published -p",
  ],
  [
    "a local source outside the project",
    { source: "local:/", root: "srv/team" },
    { paths: ["srv/team/ops/tdd"] },
    "nik add /srv/team ops/tdd -p",
  ],
])("the add command for %s", (_label, entry, namesakes, command) => {
  expect(addsOf(entry, namesakes)).toEqual([command]);
});

test("a local source inside the project is relative to the current directory", () => {
  const cwd = process.cwd();
  const entry = { source: "local:.", root: "cli/team" };
  try {
    process.chdir(projectRoot());
    expect(addsOf(entry, { paths: ["cli/team/ops/tdd"] })).toEqual([
      "nik add ./cli/team ops/tdd -p",
    ]);
    process.chdir(join(projectRoot(), "docs"));
    expect(addsOf(entry, { paths: ["cli/team/ops/tdd"] })).toEqual([
      "nik add ../cli/team ops/tdd -p",
    ]);
  } finally {
    process.chdir(cwd);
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
])("no command is offered for %s, because it would not work", (_label, entry, path) => {
  expect(addsOf(entry, { paths: [path] })).toEqual([]);
});
