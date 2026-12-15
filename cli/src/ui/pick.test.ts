import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import * as p from "@clack/prompts";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applySkill } from "../core/install/apply.ts";
import { emptyLock, type Lockfile } from "../core/install/lockfile.ts";
import { integrityOf } from "../core/skill/integrity.ts";
import type { SkillFile } from "../core/skill/files.ts";
import type { DiscoveredSkill } from "../core/source/discover.ts";
import { GitSource } from "../core/source/git-source.ts";
import type { Source } from "../core/source/index.ts";
import { LocalSource } from "../core/source/local-source.ts";
import { groupOptionsBySource, listSkills, pickSkillsToAdd, skillOption } from "./pick.ts";
import { captureEnv } from "../test-env.ts";
import { captureOutput, setInteractive } from "../test-output.ts";

const skill = (over: Partial<DiscoveredSkill> = {}): DiscoveredSkill => ({
  name: "tdd",
  path: "skills/tdd",
  ...over,
});

test("two sources with one label share a group instead of replacing it", () => {
  const rows = [
    { source: "https://github.com/acme/kit", name: "alpha" },
    { source: "git@github.com:acme/kit.git", name: "beta" },
  ];

  const groups = groupOptionsBySource(
    rows,
    (row) => row.source,
    () => "acme/kit",
    (row) => ({ value: row.name, label: row.name }),
  );

  expect(groups).toEqual({
    "acme/kit": [
      { value: "alpha", label: "alpha" },
      { value: "beta", label: "beta" },
    ],
  });
});

test("a group label that names an Object property starts its own group", () => {
  const labels = ["constructor", "__proto__"];
  const groups = groupOptionsBySource(
    labels,
    (label) => label,
    (label) => label,
    (label) => ({ value: label, label }),
  );

  expect(Object.keys(groups)).toEqual(labels);
  expect(groups["constructor"]).toEqual([{ value: "constructor", label: "constructor" }]);
  expect(groups["__proto__"]).toEqual([{ value: "__proto__", label: "__proto__" }]);
});

describe("skillOption", () => {
  test("a held skill is disabled and its description is hidden", () => {
    const option = skillOption({
      skill: skill({ description: "Write the test first." }),
      held: true,
    });
    expect(option.disabled).toBe(true);
    expect(option).not.toHaveProperty("hint");
  });

  test("a held skill keeps a hint for a reason the glyph cannot give", () => {
    const option = skillOption({
      skill: skill(),
      held: true,
      why: "installed from owner/repo, use nik remove",
    });
    expect(option.hint).toBe("installed from owner/repo, use nik remove");
  });

  test("an offerable skill is selectable and hints its description", () => {
    const option = skillOption({ skill: skill({ description: "Write the test first." }) });
    expect(option).not.toHaveProperty("disabled");
    expect(option.hint).toBe("Write the test first.");
  });

  test("an existing directory warns in the label and explains in the hint", () => {
    const option = skillOption({
      skill: skill({ description: "Write the test first." }),
      mark: "existing directory in claude",
    });
    expect(option).not.toHaveProperty("disabled");
    expect(option.hint).toBe("existing directory in claude");
  });

  test("an ambiguous skill keeps its path in both the value and the label", () => {
    const option = skillOption({ skill: skill({ ambiguous: true }) });
    expect(option.value).toBe("skills/tdd");
    expect(option.label).toContain("skills/tdd");
  });
});

describe("pickSkillsToAdd", () => {
  let tmp: string;
  let upstream: LocalSource;
  const restoreEnv = captureEnv("HOME", "NIKSI_HOME", "CLAUDE_HOME", "XDG_CONFIG_HOME");
  const files: SkillFile[] = [{ path: "SKILL.md", content: Buffer.from("hi\n"), mode: "100644" }];
  const sourceId = "https://github.com/o/r";
  const rev = { track: "auto" as const };
  const only = skill({ name: "adhd", path: "adhd" });

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), "niksi-pick-test-"));
    const sourceDir = join(tmp, "source");
    await mkdir(join(sourceDir, "adhd"), { recursive: true });
    await mkdir(join(sourceDir, "copied"), { recursive: true });
    await mkdir(join(sourceDir, "changed"), { recursive: true });
    await writeFile(join(sourceDir, "adhd", "SKILL.md"), "hi\n");
    await writeFile(join(sourceDir, "copied", "SKILL.md"), "hi\n");
    await writeFile(join(sourceDir, "changed", "SKILL.md"), "changed\n");
    upstream = new LocalSource(sourceDir, sourceId);
    process.env.NIKSI_HOME = join(tmp, "niksi-home");
    process.env.CLAUDE_HOME = join(tmp, "claude-home");
    process.env.XDG_CONFIG_HOME = join(tmp, "xdg-config");
    process.env.HOME = tmp;
  });

  afterAll(async () => {
    restoreEnv();
    await rm(tmp, { recursive: true, force: true });
  });

  test("asking for both of one shared name stops the run and names both paths", async () => {
    const exit = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit");
    });
    const written: string[] = [];
    const stderr = spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    const shared = {
      skills: [
        skill({ name: "auto", path: "a/auto", ambiguous: true }),
        skill({ name: "auto", path: "b/auto", ambiguous: true }),
      ],
      lock: emptyLock(),
      scope: "global" as const,
      agents: ["claude" as const],
      source: upstream,
      root: "",
      rev,
    };
    try {
      await expect(
        pickSkillsToAdd({ ...shared, names: ["a/auto", "b/auto"], options: { copy: false } }),
      ).rejects.toThrow("exit");
      await expect(
        pickSkillsToAdd({ ...shared, names: [], options: { all: true, copy: false } }),
      ).rejects.toThrow("exit");
      expect(written.join("")).toInclude("Cannot install two skills named auto: a/auto and b/auto");
    } finally {
      exit.mockRestore();
      stderr.mockRestore();
    }
  });

  test("matching upstream bytes extend an approved skill to a missing agent", async () => {
    const lock = emptyLock();
    await applySkill(
      {
        name: "adhd",
        source: sourceId,
        path: "adhd",
        revision: { track: "auto" },
        files: () => Promise.resolve(files),
      },
      { kind: "link", scope: "global", agents: ["claude"], lock },
    );
    const both = await pickSkillsToAdd({
      skills: [only],
      names: [],
      lock,
      scope: "global",
      agents: ["claude", "universal"],
      source: upstream,
      root: "",
      rev,
      options: { copy: false },
    });
    expect(both).toEqual({
      skills: [],
      extend: [{ skill: only, agents: ["universal"] }],
      restore: new Set(),
      asked: false,
    });

    const same = await pickSkillsToAdd({
      skills: [only],
      names: ["adhd"],
      lock,
      scope: "global",
      agents: ["claude"],
      source: upstream,
      root: "",
      rev,
      options: { copy: false },
    });
    expect(same).toEqual({ skills: [], extend: [], restore: new Set(), asked: false });
  });

  test("a skill path resolves by its last segment when no path matches", async () => {
    const picked = await pickSkillsToAdd({
      skills: [only],
      names: ["skills/adhd"],
      lock: emptyLock(),
      scope: "global",
      agents: ["claude"],
      source: upstream,
      root: "",
      rev,
      options: { copy: false },
    });
    expect(picked).toEqual({ skills: [only], extend: [], restore: new Set(), asked: false });
  });

  test("an exact path wins over another skill whose name is the last segment", async () => {
    const renamed = skill({ name: "docs", path: "skills/tdd" });
    const picked = await pickSkillsToAdd({
      skills: [renamed, skill({ name: "tdd", path: "other/tdd" })],
      names: ["skills/tdd"],
      lock: emptyLock(),
      scope: "global",
      agents: ["claude"],
      source: upstream,
      root: "",
      rev,
      options: { copy: false },
    });
    expect(picked).toEqual({ skills: [renamed], extend: [], restore: new Set(), asked: false });
  });

  test("a path relative to the discovery root selects one of two skills sharing a name", async () => {
    const first = skill({ name: "tdd", path: "skills/a/tdd", ambiguous: true });
    const second = skill({ name: "tdd", path: "skills/b/tdd", ambiguous: true });
    const picked = await pickSkillsToAdd({
      skills: [first, second],
      names: ["b/tdd"],
      lock: emptyLock(),
      scope: "global",
      agents: ["claude"],
      source: upstream,
      root: "skills",
      rev,
      options: { copy: false },
    });
    expect(picked).toEqual({ skills: [second], extend: [], restore: new Set(), asked: false });
  });

  test("a path relative to the discovery root wins over the same path from the source root", async () => {
    const outer = skill({ name: "outer", path: "lib/demo" });
    const inner = skill({ name: "inner", path: "lib/lib/demo" });
    const picked = await pickSkillsToAdd({
      skills: [outer, inner],
      names: ["lib/demo"],
      lock: emptyLock(),
      scope: "global",
      agents: ["claude"],
      source: upstream,
      root: "lib",
      rev,
      options: { copy: false },
    });
    expect(picked).toEqual({ skills: [inner], extend: [], restore: new Set(), asked: false });
  });

  test("a path matching neither a path nor a last-segment name stops the run", async () => {
    const exit = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit");
    });
    const written: string[] = [];
    const stderr = spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    try {
      await expect(
        pickSkillsToAdd({
          skills: [only],
          names: ["skills/nope"],
          lock: emptyLock(),
          scope: "global",
          agents: ["claude"],
          source: upstream,
          root: "",
          rev,
          options: { copy: false },
        }),
      ).rejects.toThrow("exit");
      expect(written.join("")).toInclude("has no skill called skills/nope");
    } finally {
      exit.mockRestore();
      stderr.mockRestore();
    }
  });

  test("changed upstream bytes return an installed skill for review", async () => {
    const lock = emptyLock();
    const changed = skill({ name: "changed", path: "changed" });
    await applySkill(
      {
        name: "changed",
        source: sourceId,
        path: "changed",
        revision: rev,
        files: () => Promise.resolve(files),
      },
      { kind: "link", scope: "global", agents: ["claude"], lock },
    );

    const picked = await pickSkillsToAdd({
      skills: [changed],
      names: ["changed"],
      lock,
      scope: "global",
      agents: ["claude", "universal"],
      source: upstream,
      root: "",
      rev,
      options: { copy: false },
    });

    expect(picked).toEqual({ skills: [changed], extend: [], restore: new Set(), asked: false });
  });

  test("--all extends a copy entry into the chosen agents its row does not name", async () => {
    const lock = emptyLock();
    const copied = skill({ name: "copied", path: "copied" });
    await applySkill(
      {
        name: "copied",
        source: sourceId,
        path: "copied",
        revision: { track: "auto" },
        files: () => Promise.resolve(files),
      },
      { kind: "agent-copy", scope: "global", agents: ["claude"], lock, managed: [] },
    );
    const picked = await pickSkillsToAdd({
      skills: [copied],
      names: [],
      lock,
      scope: "global",
      agents: ["claude", "opencode"],
      source: upstream,
      root: "",
      rev,
      options: { all: true, copy: true },
    });
    expect(picked).toEqual({
      skills: [],
      extend: [{ skill: copied, agents: ["opencode"] }],
      restore: new Set(),
      asked: false,
    });
  });

  const pathCopyLock = (...names: string[]): Lockfile => {
    const lock = emptyLock();
    for (const name of names) {
      lock.skills[name] = {
        source: sourceId,
        path: name,
        integrity: integrityOf(files),
        track: "auto",
        copy: true,
        copyPath: "published",
      };
    }
    return lock;
  };

  const inProject = async <T>(fn: () => Promise<T>): Promise<T> => {
    const project = await mkdtemp(join(tmp, "project-"));
    await mkdir(join(project, ".git"));
    const previous = process.cwd();
    process.chdir(project);
    try {
      return await fn();
    } finally {
      process.chdir(previous);
    }
  };

  test("a named approved path copy that is missing on disk comes back as a restore", async () => {
    const copied = skill({ name: "copied", path: "copied" });
    const picked = await inProject(() =>
      pickSkillsToAdd({
        skills: [copied],
        names: ["copied"],
        lock: pathCopyLock("copied"),
        scope: "project",
        agents: [],
        source: upstream,
        root: "",
        rev,
        options: { copy: true, copyPath: "published" },
      }),
    );
    expect(picked).toEqual({
      skills: [],
      extend: [{ skill: copied, agents: [] }],
      restore: new Set(["copied"]),
      asked: false,
    });
  });

  test("the picker offers a missing path copy whose upstream content changed for review", async () => {
    const copied = skill({ name: "copied", path: "copied" });
    const changed = skill({ name: "changed", path: "changed" });
    const restoreTTY = setInteractive(true);
    const multiselect = spyOn(p, "multiselect").mockResolvedValue(["changed"]);
    try {
      const picked = await inProject(() =>
        pickSkillsToAdd({
          skills: [copied, changed],
          names: [],
          lock: pathCopyLock("copied", "changed"),
          scope: "project",
          agents: [],
          source: upstream,
          root: "",
          rev,
          options: { copy: true, copyPath: "published" },
        }),
      );
      expect(picked).toEqual({
        skills: [changed],
        extend: [],
        restore: new Set(["changed"]),
        asked: true,
      });
      const [{ options }] = multiselect.mock.calls[0]!;
      expect(options.find((option) => option.value === "changed")).toMatchObject({
        hint: "missing",
      });
      expect(options.find((option) => option.value === "changed")?.disabled).toBeUndefined();
    } finally {
      multiselect.mockRestore();
      restoreTTY();
    }
  });

  const refusal = async (source: Source, entry: { source: string; path: string }) => {
    const lock = emptyLock();
    await applySkill(
      { name: "tdd", ...entry, revision: rev, files: () => Promise.resolve(files) },
      { kind: "link", scope: "global", agents: ["claude"], lock },
    );
    const exit = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit");
    });
    const output = captureOutput();
    try {
      await expect(
        pickSkillsToAdd({
          skills: [skill({ path: "plugins/b/skills/tdd" })],
          names: ["tdd"],
          lock,
          scope: "global",
          agents: ["claude"],
          source,
          root: "",
          rev,
          options: { copy: false },
        }),
      ).rejects.toThrow("exit");
      return output.text();
    } finally {
      exit.mockRestore();
      output.restore();
    }
  };

  test("a same-name skill at another path of the same repo is held by the recorded one", async () => {
    const written = await refusal(new GitSource(sourceId), {
      source: sourceId,
      path: "plugins/a/skills/tdd",
    });
    expect(written).toInclude("tdd is already installed from o/r/plugins/a/skills/tdd.");
  });

  test("a skill recorded from a URL names that URL's repo and path", async () => {
    const written = await refusal(upstream, {
      source: "https://github.com/o/other",
      path: "skills/tdd",
    });
    expect(written).toInclude("tdd is already installed from o/other/skills/tdd.");
  });

  test("a skill recorded from a local directory names that directory", async () => {
    const written = await refusal(upstream, { source: "local:/", path: "elsewhere/skills/tdd" });
    expect(written).toInclude("tdd is already installed from /elsewhere/skills/tdd.");
  });

  test("the recorded location escapes a control character in its path", async () => {
    const written = await refusal(upstream, { source: "local:/", path: "else\u202Ewhere/tdd" });
    expect(written).toInclude("tdd is already installed from /else<U+202E>where/tdd.");
  });
});

describe("listSkills", () => {
  const copy = skill({ name: "demo", path: "src/plugins/t\tx/skills/demo", shadowed: true });
  const found = {
    root: "src",
    skills: [
      copy,
      skill({ name: "demo", path: "src/skills/demo" }),
      skill({ path: "src/skills/tdd" }),
    ],
  };

  test("a shadowed plugin copy is left out unless its path is the only name", () => {
    expect(listSkills(["demo"], found)).toEqual({
      skills: found.skills.slice(1),
      known: found.skills,
      root: "src",
      names: ["demo"],
    });
    const { shadowed: _, ...alone } = copy;
    for (const names of [
      ["plugins/t\tx/skills/demo"],
      ["plugins/t\tx/skills/demo/"],
      ["./plugins/t\tx/skills/demo", copy.path],
    ]) {
      expect(listSkills(names, found)).toEqual({
        skills: [alone],
        known: [alone],
        root: copy.path,
        names: [copy.path],
      });
    }
  });

  test("a shadowed plugin copy beside another name exits 1 and escapes its path", () => {
    const exit = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit");
    });
    const output = captureOutput();
    try {
      for (const path of ["plugins/t\tx/skills/demo", "plugins/t\tx/skills/demo/"]) {
        expect(() => listSkills([path, "tdd"], found)).toThrow("exit");
      }
      expect(exit).toHaveBeenCalledTimes(2);
      expect(exit).toHaveBeenCalledWith(1);
      expect(output.text()).toInclude(
        "src/plugins/t^Ix/skills/demo must be added on its own, as the only skill in `nik add`.",
      );
    } finally {
      exit.mockRestore();
      output.restore();
    }
  });
});
