import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import * as p from "@clack/prompts";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { InstalledSkill } from "../core/install/destination.ts";
import { emptyLock, serializeLock, type Lockfile } from "../core/install/lockfile.ts";
import { skillsDir, type AgentId } from "../core/install/agents.ts";
import { linkSkill, writeCanonical } from "../core/install/link.ts";
import { materialize, storeEntryPath } from "../core/install/store.ts";
import type { DiscoveryLocation } from "../core/source/index.ts";
import { LocalSource } from "../core/source/local-source.ts";
import type { Revision } from "../core/source/revision.ts";
import type { OutdatedVerdict } from "../core/source/upstream.ts";
import { listingWith, makeSkill, recordedLock } from "../test-cli.ts";
import { captureEnv } from "../test-env.ts";
import { captureOutput, setInteractive, type CapturedOutput } from "../test-output.ts";
import { readOtherScopeLock, reportNotInstalled, reportUpdateDeps, noteReferrers } from "./deps.ts";

let tmp: string;
let repo: string;
let source: LocalSource;
let output: CapturedOutput;
let restoreTty: () => void;
const restoreEnv = captureEnv("HOME", "NIKSI_HOME", "CLAUDE_HOME", "XDG_CONFIG_HOME", "PATH");

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-deps-test-")));
  repo = join(tmp, "source");
  await makeSkill(repo, "primary", "Use /helper and /other.\n");
  await makeSkill(repo, "helper", "Back to /primary.\n");
  await makeSkill(repo, "other");
  await makeSkill(repo, "secondary", "Use /helper.\n");
  await makeSkill(repo, "linker", "Read [helper](../helper/SKILL.md).\n");
  source = new LocalSource(repo);
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

beforeEach(async () => {
  const home = await mkdtemp(join(tmp, "home-"));
  process.env.HOME = home;
  process.env.NIKSI_HOME = join(home, "niksi");
  process.env.CLAUDE_HOME = join(home, ".claude");
  process.env.XDG_CONFIG_HOME = join(home, ".config");
  process.env.PATH = "";
  output = captureOutput();
  restoreTty = setInteractive(false);
});

afterEach(() => {
  restoreEnv();
  mock.restore();
  restoreTty();
  process.exitCode = 0;
});

const printed = (): string => output.text();

const verdict = (name: string, from = source, agents: AgentId[] = ["claude"]): OutdatedVerdict => ({
  kind: "outdated",
  skill: {
    name,
    source: from.id,
    path: name,
    integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    track: "auto",
    copy: true,
    agents,
  },
  source: from,
  upstream: { track: "auto" },
  ahead: 0,
});

const noDiff = { stat: "", patch: "" };

const COMMIT = "c".repeat(40);

const pinned = (name: string, upstream: Omit<Revision, "track">): OutdatedVerdict => {
  const base = verdict(name);
  return {
    ...base,
    skill: { ...base.skill, track: "pin" },
    upstream: { ...upstream, track: "pin" },
  };
};

const recorded = (...names: string[]): Lockfile => recordedLock(source.id, ...names);

const linked = async (...agents: AgentId[]): Promise<Lockfile> => {
  await writeCanonical("helper", await source.fetchFiles(undefined, "helper"), "global");
  for (const agent of agents) await linkSkill("helper", "global", agent);
  return recorded("helper");
};

interface Reported {
  text: string;
  skills: string[];
  location?: DiscoveryLocation;
  file?: string;
}

// Reports what a skill named primary, at the discovery root, mentions in a source of these skills.
const report = async ({
  text,
  skills,
  location = { source: "https://github.com/o/r" },
  file = "SKILL.md",
}: Reported): Promise<void> => {
  const listing = await listingWith(
    skills.map((path) => ({ name: basename(path), path })),
    location.root,
  );
  const missing = listing.missing(
    [
      {
        name: "primary",
        path: join(location.root ?? "", "primary"),
        files: [{ path: file, content: Buffer.from(text), mode: "100644" }],
      },
    ],
    () => false,
  );
  reportNotInstalled(missing, listing, location, { scope: "project" });
};

const expectNoAddCommand = async (location: DiscoveryLocation): Promise<void> => {
  await report({ text: "Use /helper.", skills: ["plugins/x/helper"], location });
  expect(printed()).toContain("●  primary mentions helper at SKILL.md:1. Not installed.");
  expect(printed()).toContain("●  Cannot suggest an add command for this source.");
  expect(printed()).not.toContain("nik add");
};

test("missing dependencies without a recorded revision warn without a broad add command", async () => {
  await expectNoAddCommand({ source: "https://github.com/o/r", root: "plugins/x" });
});

test("missing dependencies under a rooted SSH source warn without a broad add command", async () => {
  await expectNoAddCommand({ source: "git@github.com:o/r", root: "plugins/x", branch: "main" });
});

test("a dependency warning escapes control characters in the file path", async () => {
  await report({
    text: "Use /helper.",
    skills: ["helper"],
    file: "docs/\u001B[2J\u202E.md",
  });
  expect(printed()).not.toContain("\u001B[2J");
  expect(printed()).toContain("primary mentions helper at docs/^[[2J<U+202E>.md:1. Not installed.");
});

test("a dependency path with control characters gets no add command", async () => {
  const skills = ["a/twin", "b/\u001B[2J/twin"];
  await report({ text: "Use /twin.", skills });
  await report({ text: "Use [it](<../b/\u001B[2J/twin>).", skills });
  expect(printed()).not.toContain("\u001B[2J");
  expect(printed()).not.toContain("nik add");
  expect(printed().split("primary mentions twin at SKILL.md:1.")).toHaveLength(3);
  expect(printed()).toContain(
    "●  Cannot generate an add command: a dependency name or path holds control characters.",
  );
});

test("a link to one skill of a shared name appears in the add command by its path", async () => {
  await report({
    text: "Use /helper and [it](../b/twin/SKILL.md).",
    skills: ["helper", "a/twin", "b/twin"],
  });
  expect(printed()).toContain("primary mentions twin at SKILL.md:1. Not installed.");
  expect(printed()).toContain("Add them: nik add https://github.com/o/r helper b/twin -p\n");
});

test("a mention of a shared name gets one add command per path, apart from the other skills", async () => {
  await report({ text: "Use /helper and /twin.", skills: ["helper", "a/twin", "b/twin"] });
  expect(printed()).toContain("Add it: nik add https://github.com/o/r helper -p\n");
  expect(printed()).toContain(
    [
      "●  2 skills are named twin. Add the one you need:",
      "│    nik add https://github.com/o/r a/twin -p",
      "│    nik add https://github.com/o/r b/twin -p\n",
    ].join("\n"),
  );
  expect(printed()).not.toMatch(/nik add \S+ twin/u);
});

test("a shadowed plugin copy gets an add command of its own", async () => {
  await report({
    text: "Use /helper, [demo](../plugins/tool/skills/demo), and [twin](../plugins/b/skills/twin).",
    skills: [
      "skills/helper",
      "skills/demo",
      "plugins/tool/skills/demo",
      "plugins/a/skills/twin",
      "plugins/b/skills/twin",
    ],
  });
  expect(printed()).toContain(
    "Add them: nik add https://github.com/o/r helper plugins/b/skills/twin -p\n",
  );
  expect(printed()).toContain(
    "Add it: nik add https://github.com/o/r plugins/tool/skills/demo -p\n",
  );
});

test("a dependency path with shell characters is one quoted argument in the add command", async () => {
  await report({
    text: "Use [demo](<../plugins/my tool/skills/demo>) and [twin](<../plugins/it's/skills/twin>).",
    skills: [
      "skills/demo",
      "plugins/my tool/skills/demo",
      "plugins/a/skills/twin",
      "plugins/it's/skills/twin",
    ],
  });
  expect(printed()).toContain(
    "Add it: nik add https://github.com/o/r 'plugins/my tool/skills/demo' -p\n",
  );
  expect(printed()).toContain(
    "Add it: nik add https://github.com/o/r 'plugins/it'\\''s/skills/twin' -p\n",
  );
});

test("a dependency path in the add command is relative to the discovery root", async () => {
  await report({
    text: "Use [it](../b/twin/SKILL.md).",
    skills: ["plugins/a/twin", "plugins/b/twin"],
    location: { source: "https://github.com/o/r", branch: "main", root: "plugins" },
  });
  expect(printed()).toContain(
    "Add it: nik add https://github.com/o/r/tree/main/plugins b/twin -p\n",
  );
});

describe("reportUpdateDeps", () => {
  test("missing dependencies are reported and never installed", async () => {
    setInteractive(true);
    const multiselect = spyOn(p, "multiselect");
    const lock = emptyLock();

    await reportUpdateDeps(
      [
        {
          verdict: verdict("primary"),
          files: await source.fetchFiles(undefined, "primary"),
          diff: noDiff,
        },
      ],
      lock,
      { scope: "project", enabled: emptyLock() },
      "global",
    );

    const text = printed();
    expect(text).toContain("primary mentions helper at SKILL.md:5. Not installed.");
    expect(text).toContain(`Add them: nik add ${repo} helper other -g`);
    expect(multiselect).not.toHaveBeenCalled();
    expect(lock.skills).toEqual({});
  });

  test("a group of pinned skills carries the reviewed tag in the add command", async () => {
    await reportUpdateDeps(
      [
        {
          verdict: pinned("primary", { commit: COMMIT, pinnedAs: "v2.0.0", tag: "v2.0.0" }),
          files: await source.fetchFiles(undefined, "primary"),
          diff: noDiff,
        },
      ],
      emptyLock(),
      { scope: "project", enabled: emptyLock() },
      "global",
    );

    expect(printed()).toContain(`Add them: nik add ${repo}@v2.0.0 helper other -g`);
  });

  test.each([
    ["no tag", {}],
    ["a tag that cannot follow @", { pinnedAs: "primary@v2.0.0", tag: "primary@v2.0.0" }],
    ["a tag with a slash", { pinnedAs: "release/2", tag: "release/2" }],
    ["a tag with a hash", { pinnedAs: "v2#1", tag: "v2#1" }],
    ["a tag that a shell expands", { pinnedAs: "v2.0.0+$USER", tag: "v2.0.0+$USER" }],
  ])("a pinned group with %s carries the reviewed commit", async (_, ref) => {
    await reportUpdateDeps(
      [
        {
          verdict: pinned("primary", { commit: COMMIT, ...ref }),
          files: await source.fetchFiles(undefined, "primary"),
          diff: noDiff,
        },
      ],
      emptyLock(),
      { scope: "project", enabled: emptyLock() },
      "global",
    );

    expect(printed()).toContain(`Add them: nik add ${repo}@${COMMIT} helper other -g`);
  });

  test("a mixed group pins only the dependencies that pinned skills alone mention", async () => {
    await reportUpdateDeps(
      [
        {
          verdict: verdict("secondary"),
          files: await source.fetchFiles(undefined, "secondary"),
          diff: noDiff,
        },
        {
          verdict: pinned("primary", { commit: COMMIT, pinnedAs: "v2.0.0", tag: "v2.0.0" }),
          files: await source.fetchFiles(undefined, "primary"),
          diff: noDiff,
        },
      ],
      emptyLock(),
      { scope: "project", enabled: emptyLock() },
      "global",
    );

    expect(printed()).toContain(`Add it: nik add ${repo} helper -g\n`);
    expect(printed()).toContain(`Add it: nik add ${repo}@v2.0.0 other -g\n`);
  });

  test("a rooted mixed group names the followed branch and the reviewed tag in its tree URLs", async () => {
    const remote = join(tmp, "remote");
    const root = "plugins/x";
    await makeSkill(join(remote, root), "primary", "Use /helper and /other.\n");
    await makeSkill(join(remote, root), "secondary", "Use /helper.\n");
    await makeSkill(join(remote, root), "helper");
    await makeSkill(join(remote, root), "other");
    const plugins = new LocalSource(remote);
    const recordedAt = (name: string, entry: Partial<InstalledSkill>): InstalledSkill => ({
      ...verdict(name, plugins).skill,
      source: "https://github.com/o/r",
      path: `${root}/${name}`,
      root,
      branch: "main",
      ...entry,
    });
    const files = (name: string) => plugins.fetchFiles(undefined, `${root}/${name}`);

    await reportUpdateDeps(
      [
        {
          verdict: {
            ...verdict("primary", plugins),
            skill: recordedAt("primary", { track: "pin", pinnedAs: "v1.0.0" }),
            upstream: { commit: COMMIT, branch: "main", track: "pin", pinnedAs: "v2.0.0" },
          },
          files: await files("primary"),
          diff: noDiff,
        },
        {
          verdict: {
            ...verdict("secondary", plugins),
            skill: recordedAt("secondary", { tag: "v1.0.0" }),
            upstream: { commit: COMMIT, branch: "main", track: "auto", tag: "v2.0.0" },
          },
          files: await files("secondary"),
          diff: noDiff,
        },
      ],
      emptyLock(),
      { scope: "project", enabled: emptyLock() },
      "global",
    );

    expect(printed()).toContain(
      "Add it: nik add https://github.com/o/r/tree/main/plugins/x helper -g\n",
    );
    expect(printed()).toContain(
      "Add it: nik add https://github.com/o/r/tree/v2.0.0/plugins/x@v2.0.0 other -g\n",
    );
  });

  test("a Markdown link to another skill's SKILL.md counts as a mention", async () => {
    await reportUpdateDeps(
      [
        {
          verdict: verdict("linker"),
          files: await source.fetchFiles(undefined, "linker"),
          diff: noDiff,
        },
      ],
      emptyLock(),
      { scope: "project", enabled: emptyLock() },
      "global",
    );

    expect(printed()).toContain("linker mentions helper at SKILL.md:5. Not installed.");
  });

  test("links to two shadowed copies of one name each get an add command", async () => {
    const shadowing = join(tmp, "two-shadowed");
    await makeSkill(
      join(shadowing, "skills"),
      "uses-a",
      "Read [a](../../plugins/a/skills/demo/SKILL.md).\n",
    );
    await makeSkill(
      join(shadowing, "skills"),
      "uses-b",
      "Read [b](../../plugins/b/skills/demo/SKILL.md).\n",
    );
    await makeSkill(join(shadowing, "skills"), "demo");
    await makeSkill(join(shadowing, "plugins/a/skills"), "demo");
    await makeSkill(join(shadowing, "plugins/b/skills"), "demo");
    const shadowedSource = new LocalSource(shadowing);
    const updated = async (name: string) => {
      const base = verdict(name, shadowedSource);
      return {
        verdict: { ...base, skill: { ...base.skill, path: `skills/${name}` } },
        files: await shadowedSource.fetchFiles(undefined, `skills/${name}`),
        diff: noDiff,
      };
    };

    await reportUpdateDeps(
      [await updated("uses-a"), await updated("uses-b")],
      emptyLock(),
      { scope: "global", enabled: emptyLock() },
      "project",
    );

    expect(printed()).toContain(`Add it: nik add ${shadowing} plugins/a/skills/demo -p\n`);
    expect(printed()).toContain(`Add it: nik add ${shadowing} plugins/b/skills/demo -p\n`);
  });

  test("a link in one updated skill settles the shared name that another one mentions", async () => {
    const twins = join(tmp, "shared-name");
    await makeSkill(twins, "links", "Read [it](../b/twin/SKILL.md).\n");
    await makeSkill(twins, "names", "Use /twin.\n");
    await makeSkill(join(twins, "a"), "twin");
    await makeSkill(join(twins, "b"), "twin");
    const shared = new LocalSource(twins);
    const updated = async (name: string) => ({
      verdict: verdict(name, shared),
      files: await shared.fetchFiles(undefined, name),
      diff: noDiff,
    });
    const run = async (...names: string[]) =>
      reportUpdateDeps(
        await Promise.all(names.map(updated)),
        emptyLock(),
        { scope: "global", enabled: emptyLock() },
        "project",
      );

    await run("names");
    expect(printed()).toContain("2 skills are named twin. Add the one you need:");
    expect(printed()).toContain(`nik add ${twins} a/twin -p\n`);

    await run("links", "names");
    expect(printed()).toContain(`Add it: nik add ${twins} b/twin -p\n`);
    expect(printed()).not.toMatch(/Add it: nik add \S+ twin/u);
  });

  test("a recorded discovery root scopes the check and the add hint to that subtree", async () => {
    const collection = join(tmp, "collection");
    await makeSkill(join(collection, "plugins", "x"), "primary", "Use /helper and /friend.\n");
    await makeSkill(join(collection, "plugins", "x"), "helper");
    await makeSkill(join(collection, "plugins", "y"), "other", "Use /friend.\n");
    await makeSkill(join(collection, "plugins", "y"), "friend");
    const plugins = new LocalSource(collection);
    const rooted = (name: string, root: string): OutdatedVerdict => {
      const base = verdict(name, plugins);
      return { ...base, skill: { ...base.skill, path: `${root}/${name}`, root } };
    };

    await reportUpdateDeps(
      [
        {
          verdict: rooted("primary", "plugins/x"),
          files: await plugins.fetchFiles(undefined, "plugins/x/primary"),
          diff: noDiff,
        },
        {
          verdict: rooted("other", "plugins/y"),
          files: await plugins.fetchFiles(undefined, "plugins/y/other"),
          diff: noDiff,
        },
      ],
      emptyLock(),
      { scope: "project", enabled: emptyLock() },
      "global",
    );

    const text = printed();
    expect(text).toContain("primary mentions helper at SKILL.md:5. Not installed.");
    expect(text).not.toContain("primary mentions friend");
    expect(text).toContain(`Add it: nik add ${join(collection, "plugins", "x")} helper -g`);
    expect(text).toContain(`Add it: nik add ${join(collection, "plugins", "y")} friend -g`);
  });

  test("a dependency linked globally for the selected agent is not reported missing in a project update", async () => {
    await reportUpdateDeps(
      [
        {
          verdict: verdict("primary"),
          files: await source.fetchFiles(undefined, "primary"),
          diff: noDiff,
        },
      ],
      emptyLock(),
      { scope: "global", enabled: await linked("claude") },
      "project",
    );

    const text = printed();
    expect(text).toContain("primary mentions helper, recorded in global scope.");
    expect(text).toContain(`Add it: nik add ${repo} other -p\n`);
  });

  test("a dependency needed by different agents is reported for the agent without it", async () => {
    await reportUpdateDeps(
      [
        {
          verdict: verdict("primary"),
          files: await source.fetchFiles(undefined, "primary"),
          diff: noDiff,
        },
        {
          verdict: verdict("secondary", source, ["universal"]),
          files: await source.fetchFiles(undefined, "secondary"),
          diff: noDiff,
        },
      ],
      emptyLock(),
      { scope: "global", enabled: await linked("claude") },
      "project",
    );

    expect(printed()).toContain("primary mentions helper, recorded in global scope.");
    expect(printed()).toContain("secondary mentions helper at SKILL.md:5. Not installed.");
    expect(printed()).toContain(`Add them: nik add ${repo} other helper -p\n`);
  });

  test("an agent copy in the other scope counts only while its recorded agent has the copy", async () => {
    const other = recorded("helper");
    Object.assign(other.skills["helper"]!, { copy: true, agents: ["claude"] });
    await makeSkill(skillsDir("global", "claude"), "helper");

    await reportUpdateDeps(
      [
        {
          verdict: verdict("primary"),
          files: await source.fetchFiles(undefined, "primary"),
          diff: noDiff,
        },
      ],
      emptyLock(),
      { scope: "global", enabled: other },
      "project",
    );

    expect(printed()).toContain(`Add it: nik add ${repo} other -p\n`);
    await rm(join(skillsDir("global", "claude"), "helper"), { recursive: true });
    await reportUpdateDeps(
      [
        {
          verdict: verdict("primary"),
          files: await source.fetchFiles(undefined, "primary"),
          diff: noDiff,
        },
      ],
      emptyLock(),
      { scope: "global", enabled: other },
      "project",
    );
    expect(printed()).toContain(`Add them: nik add ${repo} helper other -p\n`);
  });

  test("a source that cannot be read skips the check with a warning", async () => {
    const gone = new LocalSource(join(tmp, "missing"));

    await reportUpdateDeps(
      [{ verdict: verdict("primary", gone), files: [], diff: noDiff }],
      emptyLock(),
      { scope: "global", enabled: emptyLock() },
      "project",
    );

    expect(printed()).toContain(
      `●  ${join(tmp, "missing")}: dependency check skipped. no such directory: ${join(tmp, "missing")}`,
    );
  });
});

describe("readOtherScopeLock", () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmp, "home-"));
    process.env.NIKSI_HOME = home;
  });

  test("a project scope reads the enabled global entries", async () => {
    const lock = recorded("helper", "off");
    lock.skills["off"]!.disabled = true;
    await writeFile(join(home, "niksi-lock.json"), serializeLock(lock));

    expect(await readOtherScopeLock("project")).toEqual({
      scope: "global",
      enabled: recorded("helper"),
    });
  });

  test("an unreadable lockfile counts nothing and warns", async () => {
    await mkdir(join(home, "niksi-lock.json"));

    expect(await readOtherScopeLock("project")).toEqual({ scope: "global", enabled: emptyLock() });
    expect(printed()).toContain("Dependency check ignores global scope.");
    expect(printed()).toContain("▲  ");
  });
});

const stored = async (name: string, body: string): Promise<InstalledSkill> => {
  const files = [{ path: "SKILL.md", content: Buffer.from(body), mode: "100644" }];
  const { integrity } = await materialize("https://github.com/o/r", name, files);
  return { name, source: "https://github.com/o/r", path: name, integrity, track: "auto" };
};

const unreadable = async (name: string): Promise<InstalledSkill> => {
  const skill = await stored(name, "hand off to /grilling");
  const entry = storeEntryPath(skill.source, skill.name, skill.integrity);
  await rm(entry, { recursive: true });
  await writeFile(entry, "not a directory");
  return skill;
};

describe("noteReferrers", () => {
  test("one line per referenced target names its sorted referrers from the store", async () => {
    const survivors = [
      await stored("wayfinder", "hand off to /grilling and /tdd"),
      await stored("implement", "run the `grilling` skill"),
    ];

    await noteReferrers(survivors, ["grilling", "tdd", "research"]);

    const text = printed();
    expect(text).toContain("●  grilling is referenced by implement, wayfinder");
    expect(text).toContain("tdd is referenced by wayfinder");
    expect(text).not.toContain("research");
  });

  test("a survivor missing from the store is skipped", async () => {
    const gone: InstalledSkill = {
      ...(await stored("gone", "hand off to /grilling")),
      source: "https://github.com/o/other",
    };

    await noteReferrers([gone], ["grilling"]);

    expect(printed()).toBe("");
  });

  test("a survivor whose store entry cannot be read is skipped with a warning", async () => {
    const survivors = [await unreadable("broken"), await stored("wayfinder", "then /grilling")];

    await noteReferrers(survivors, ["grilling"]);

    const text = printed();
    expect(text).toContain("●  broken: mention check skipped. ENOTDIR");
    expect(text).toContain("grilling is referenced by wayfinder");
  });

  test("a Markdown link to a selected skill in the same source names its referrer", async () => {
    const survivors = [
      await stored("wayfinder", "Read [it](../grilling/SKILL.md)."),
      await stored("grilling", "red, green"),
    ];

    await noteReferrers(survivors, ["grilling"]);

    expect(printed()).toContain("grilling is referenced by wayfinder");
  });

  test("a selected skill is never read", async () => {
    await noteReferrers([await unreadable("broken")], ["broken", "grilling"]);

    expect(printed()).toBe("");
  });
});
