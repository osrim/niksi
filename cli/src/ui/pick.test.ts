import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applySkill } from "../core/install/apply.ts";
import { emptyLock, type Lockfile } from "../core/install/lockfile.ts";
import { integrityOf } from "../core/skill/integrity.ts";
import type { SkillFile } from "../core/skill/files.ts";
import { GitSource } from "../core/source/git-source.ts";
import type { Source } from "../core/source/index.ts";
import type { ListedSkill, Listing } from "../core/source/listing.ts";
import { LocalSource } from "../core/source/local-source.ts";
import { groupOptionsBySource, pickSkillsToAdd, skillOption } from "./pick.ts";
import * as picker from "./search-picker.ts";
import { listingWith } from "../test-cli.ts";
import { captureEnv } from "../test-env.ts";
import { captureOutput, setInteractive } from "../test-output.ts";

const skill = (over: Partial<ListedSkill> = {}): ListedSkill => ({
  name: "tdd",
  path: "skills/tdd",
  selector: over.name ?? "tdd",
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
  test("a held skill is disabled and says that it is installed", () => {
    const option = skillOption({
      skill: skill({ description: "Write the test first." }),
      held: true,
    });
    expect(option.disabled).toBe(true);
    expect(option.hint).toBe("installed • Write the test first.");
  });

  test("a held skill says why, and what to do", () => {
    const option = skillOption({
      skill: skill(),
      held: true,
      why: "installed from owner/repo, use nik remove",
    });
    expect(option.hint).toBe("installed from owner/repo, use nik remove");
  });

  test("a long description of several lines reaches the picker whole, on one line", () => {
    const description = `${"Plan the work. ".repeat(8)}\n  Then keep a glossary.\n`;
    const option = skillOption({ skill: skill({ description }) });
    expect(option.hint).toBe(`${"Plan the work. ".repeat(8)}Then keep a glossary.`);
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
    expect(option.hint).toBe("existing directory in claude • Write the test first.");
  });

  test("a skill that its name does not select shows its path, and its selector is the value", () => {
    const shared = skill({ path: "lib/a/t\tdd", selector: "a/t\tdd" });
    for (const held of [false, true]) {
      const option = skillOption({ skill: shared, held });
      expect(option.value).toBe("a/t\tdd");
      expect(String(option.label)).toStartWith("tdd  lib/a/t^Idd");
    }
    expect(String(skillOption({ skill: skill() }).label)).toBe("tdd");
    expect(String(skillOption({ skill: skill({ name: "t\tdd" }), held: true }).label)).toStartWith(
      "t^Idd",
    );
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

  const listed = async (
    skills: ListedSkill[],
    names: string[] = [],
    source: Source = upstream,
  ): Promise<{ listing: Listing; requested: ListedSkill[] }> => {
    const listing = await listingWith(skills, "", source);
    const requested = listing.offered.filter(({ name }) => names.includes(name));
    return { listing, requested };
  };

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

  test("--all with two skills of one name stops the run and names both paths", async () => {
    const exit = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit");
    });
    const output = captureOutput();
    try {
      await expect(
        pickSkillsToAdd({
          ...(await listed([
            skill({ name: "auto", path: "a/auto" }),
            skill({ name: "auto", path: "b/auto" }),
          ])),
          lock: emptyLock(),
          scope: "global",
          agents: ["claude"],
          options: { all: true, copy: false },
        }),
      ).rejects.toThrow("exit");
      expect(output.text()).toInclude("Cannot install two skills named auto: a/auto and b/auto");
    } finally {
      exit.mockRestore();
      output.restore();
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
      ...(await listed([only])),
      lock,
      scope: "global",
      agents: ["claude", "universal"],
      options: { copy: false },
    });
    expect(both).toEqual({
      skills: [],
      extend: [{ skill: only, agents: ["universal"] }],
      restore: new Set(),
      upToDate: [],
      held: [],
    });

    const same = await pickSkillsToAdd({
      ...(await listed([only], ["adhd"])),
      lock,
      scope: "global",
      agents: ["claude"],
      options: { copy: false },
    });
    expect(same).toEqual({
      skills: [],
      extend: [],
      restore: new Set(),
      upToDate: ["adhd"],
      held: [],
    });
  });

  test("a source with nothing to add tells the skills in place from the held ones", async () => {
    const lock = emptyLock();
    const current = skill({ name: "current", path: "adhd" });
    const disabled = skill({ name: "disabled", path: "copied" });
    const elsewhere = skill({ name: "elsewhere", path: "here" });
    for (const { name, path } of [current, disabled, { name: "elsewhere", path: "there" }]) {
      await applySkill(
        { name, source: sourceId, path, revision: rev, files: () => Promise.resolve(files) },
        { kind: "link", scope: "global", agents: ["claude"], lock },
      );
    }
    lock.skills["disabled"]!.disabled = true;

    const picked = await pickSkillsToAdd({
      ...(await listed([current, disabled, elsewhere])),
      lock,
      scope: "global",
      agents: ["claude"],
      options: { copy: false },
    });

    expect(picked).toMatchObject({
      skills: [],
      extend: [],
      upToDate: ["current"],
      held: ["disabled", "elsewhere"],
    });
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
      ...(await listed([changed], ["changed"])),
      lock,
      scope: "global",
      agents: ["claude", "universal"],
      options: { copy: false },
    });

    expect(picked).toEqual({
      skills: [changed],
      extend: [],
      restore: new Set(),
      upToDate: [],
      held: [],
    });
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
      ...(await listed([copied])),
      lock,
      scope: "global",
      agents: ["claude", "opencode"],
      options: { all: true, copy: true },
    });
    expect(picked).toEqual({
      skills: [],
      extend: [{ skill: copied, agents: ["opencode"] }],
      restore: new Set(),
      upToDate: [],
      held: [],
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
    const picked = await inProject(async () =>
      pickSkillsToAdd({
        ...(await listed([copied], ["copied"])),
        lock: pathCopyLock("copied"),
        scope: "project",
        agents: [],
        options: { copy: true, copyPath: "published" },
      }),
    );
    expect(picked).toEqual({
      skills: [],
      extend: [{ skill: copied, agents: [] }],
      restore: new Set(["copied"]),
      upToDate: [],
      held: [],
    });
  });

  test("the picker offers a missing path copy whose upstream content changed for review", async () => {
    const copied = skill({ name: "copied", path: "copied" });
    const changed = skill({ name: "changed", path: "changed" });
    const restoreTTY = setInteractive(true);
    const search = spyOn(picker, "searchPicker").mockResolvedValue(["changed"]);
    try {
      const picked = await inProject(async () =>
        pickSkillsToAdd({
          ...(await listed([copied, changed])),
          lock: pathCopyLock("copied", "changed"),
          scope: "project",
          agents: [],
          options: { copy: true, copyPath: "published" },
        }),
      );
      expect(picked).toEqual({
        skills: [changed],
        extend: [],
        restore: new Set(["changed"]),
        upToDate: [],
        held: [],
      });
      const [{ options }] = search.mock.calls[0]!;
      expect(options.find((option) => option.value === "changed")).toMatchObject({
        hint: "missing",
      });
      expect(options.find((option) => option.value === "changed")?.disabled).toBeUndefined();
    } finally {
      search.mockRestore();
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
          ...(await listed([skill({ path: "plugins/b/skills/tdd" })], ["tdd"], source)),
          lock,
          scope: "global",
          agents: ["claude"],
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
});
