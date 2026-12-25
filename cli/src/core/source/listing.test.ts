import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { commitAll, initRepo, listingWith, makeSkill } from "../../test-cli.ts";
import { captureEnv } from "../../test-env.ts";
import { readDirFiles, type SkillFile } from "../skill/files.ts";
import { parseCoordinate } from "./coordinate.ts";
import type { DiscoveredSkill } from "./discover.ts";
import { GitSource } from "./git-source.ts";
import { sourceForCoordinate } from "./index.ts";
import { openCoordinate, openRevision, skillNamedAsRef, type Listing } from "./listing.ts";
import { LocalSource } from "./local-source.ts";

const at = (path: string, name = path.split("/").at(-1)!): DiscoveredSkill => ({ name, path });

const selected = (listing: Listing, ...typed: string[]): string[] => {
  const selection = listing.select(typed);
  if (selection.kind !== "selected") throw new Error(JSON.stringify(selection));
  return selection.skills.map((skill) => skill.path);
};

const offered = (listing: Listing): string[][] =>
  listing.offered.map((skill) => [skill.path, skill.selector]);

describe("offered skills", () => {
  // Tree of ctxrs/ctx at 33ba4645: the same ctx skill in skills/ and in its plugin.
  test("a skills/<name> skill is offered in place of a plugin skill of the same name", async () => {
    const listing = await listingWith([at("plugins/ctx/skills/ctx"), at("skills/ctx")]);
    expect(offered(listing)).toEqual([["skills/ctx", "ctx"]]);
  });

  test("a plugin copy is left out by its name, whatever its directory", async () => {
    const skills = [at("skills/pdf"), at("plugins/x/skills/pdf-tools", "pdf")];
    expect(offered(await listingWith(skills))).toEqual([["skills/pdf", "pdf"]]);
  });

  // Tree of DeadInternetStudios/100x-engineer-skill at v0.1.5: a build copies skills/ into its plugin.
  test("a listing rooted at the plugin offers the plugin's own copies", async () => {
    const plugin = [at("plugins/100x/skills/100x"), at("plugins/100x/skills/plugin-only")];
    expect(offered(await listingWith([at("skills/100x"), ...plugin]))).toEqual([
      ["skills/100x", "100x"],
      ["plugins/100x/skills/plugin-only", "plugin-only"],
    ]);
    expect(offered(await listingWith(plugin, "plugins/100x"))).toEqual([
      ["plugins/100x/skills/100x", "100x"],
      ["plugins/100x/skills/plugin-only", "plugin-only"],
    ]);
  });

  test("two plugin skills of one name are both offered, each by its path", async () => {
    const listing = await listingWith([
      at("plugins/a/skills/demo"),
      at("plugins/b/skills/demo"),
      at("skills/real"),
    ]);
    expect(offered(listing)).toEqual([
      ["plugins/a/skills/demo", "plugins/a/skills/demo"],
      ["plugins/b/skills/demo", "plugins/b/skills/demo"],
      ["skills/real", "real"],
    ]);
  });

  test("discovery in a real tree gives the same split", async () => {
    const dir = await mkdtemp(join(tmpdir(), "niksi-listing-tree-"));
    try {
      await makeSkill(join(dir, "skills"), "demo");
      await makeSkill(join(dir, "plugins/x/skills"), "demo");
      await makeSkill(join(dir, "plugins/x/skills"), "extra");
      const source = new LocalSource(dir);
      expect(offered(await openRevision(source, { track: "auto" }))).toEqual([
        ["skills/demo", "demo"],
        ["plugins/x/skills/extra", "extra"],
      ]);
      expect(offered(await openRevision(source, { track: "auto" }, "plugins/x"))).toEqual([
        ["plugins/x/skills/demo", "demo"],
        ["plugins/x/skills/extra", "extra"],
      ]);
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});

const shadowing = () =>
  listingWith(
    [at("src/plugins/x/skills/demo"), at("src/skills/demo"), at("src/skills/tdd")],
    "src",
  );

describe("selecting what a person typed", () => {
  test("a skill path resolves by its last segment when no path matches", async () => {
    expect(selected(await listingWith([at("adhd")]), "skills/adhd")).toEqual(["adhd"]);
  });

  test("an exact path wins over another skill whose name is the last segment", async () => {
    const listing = await listingWith([at("skills/tdd", "docs"), at("other/tdd")]);
    expect(selected(listing, "skills/tdd")).toEqual(["skills/tdd"]);
  });

  test("a path relative to the discovery root selects one of two skills sharing a name", async () => {
    const listing = await listingWith([at("skills/a/tdd"), at("skills/b/tdd")], "skills");
    expect(selected(listing, "b/tdd")).toEqual(["skills/b/tdd"]);
    expect(selected(listing, "skills/b/tdd/")).toEqual(["skills/b/tdd"]);
  });

  test("a path relative to the discovery root wins over the same path from the source root", async () => {
    const listing = await listingWith(
      [at("lib/demo", "outer"), at("lib/lib/demo", "inner")],
      "lib",
    );
    expect(selected(listing, "lib/demo")).toEqual(["lib/lib/demo"]);
  });

  test("one skill typed as a name and as a path is selected once", async () => {
    const listing = await listingWith([at("skills/tdd"), at("skills/pdf")]);
    expect(selected(listing, "tdd", "skills/tdd", "pdf")).toEqual(["skills/tdd", "skills/pdf"]);
    expect(selected(listing)).toEqual([]);
  });

  test("a name that no skill has comes back with the near names, or with every selector", async () => {
    const listing = await listingWith([at("a/twin"), at("b/twin"), at("grilling")]);
    const selectors = ["a/twin", "b/twin", "grilling"];
    expect(listing.select(["skills/nope", "grilling"])).toEqual({
      kind: "unknown",
      typed: ["skills/nope"],
      guesses: [],
      selectors,
    });
    expect(listing.select(["griling"])).toEqual({
      kind: "unknown",
      typed: ["griling"],
      guesses: ["grilling"],
      selectors,
    });
  });

  test("a name that two skills share comes back with the path of each", async () => {
    const listing = await listingWith([at("lib/a/twin"), at("lib/b/twin"), at("lib/tdd")], "lib");
    expect(listing.select(["twin", "tdd"])).toEqual({
      kind: "shared",
      names: ["twin"],
      selectors: ["a/twin", "b/twin"],
    });
  });

  test("both paths of one shared name come back as two skills with one name", async () => {
    const listing = await listingWith([at("a/auto"), at("b/auto")]);
    expect(listing.select(["a/auto", "b/auto"])).toEqual({
      kind: "same-name",
      name: "auto",
      paths: ["a/auto", "b/auto"],
    });
  });

  test("a name means the skills/ copy, and the plugin copy's path selects it alone, as its own root", async () => {
    const listing = await shadowing();
    expect(selected(listing, "demo")).toEqual(["src/skills/demo"]);

    const copy = "src/plugins/x/skills/demo";
    for (const typed of [
      ["plugins/x/skills/demo"],
      ["plugins/x/skills/demo/"],
      ["./plugins/x/skills/demo", copy],
    ]) {
      const selection = listing.select(typed);
      if (selection.kind !== "selected") throw new Error(selection.kind);
      expect(selection.skills.map((skill) => skill.path)).toEqual([copy]);
      expect(selection.listing.root).toBe(copy);
      expect(offered(selection.listing)).toEqual([[copy, "plugins/x/skills/demo"]]);
    }
  });

  test("a plugin copy whose directory has another name keeps its selector in its own listing", async () => {
    const listing = await listingWith(
      [at("col/skills/demo"), at("col/plugins/x/skills/pdf-tools", "demo")],
      "col",
    );
    const selection = listing.select(["plugins/x/skills/pdf-tools"]);
    if (selection.kind !== "selected") throw new Error(selection.kind);
    const [copy] = selection.skills;
    expect(selected(selection.listing, copy!.selector)).toEqual([copy!.path]);
  });

  test("a plugin copy beside any other word is refused with its path", async () => {
    const listing = await shadowing();
    const alone = { kind: "alone" as const, paths: ["src/plugins/x/skills/demo"] };
    expect(listing.select(["plugins/x/skills/demo", "tdd"])).toEqual(alone);
    expect(listing.select(["demo", "plugins/x/skills/demo/"])).toEqual(alone);
    expect(listing.select(["plugins/x/skills/demo", "nope"])).toEqual(alone);
  });
});

describe("the selector of a skill", () => {
  const trees: Array<[string, string, Array<[DiscoveredSkill, string]>]> = [
    [
      "shadowed and ambiguous copies",
      "",
      [
        [at("skills/demo"), "demo"],
        [at("plugins/x/skills/demo"), "plugins/x/skills/demo"],
        [at("plugins/y/skills/demo"), "plugins/y/skills/demo"],
        [at("plugins/x/skills/twin"), "plugins/x/skills/twin"],
        [at("plugins/y/skills/twin"), "plugins/y/skills/twin"],
        [at("skills/tdd"), "tdd"],
      ],
    ],
    [
      "a shadowed copy below a discovery root",
      "src",
      [
        [at("src/skills/demo"), "demo"],
        [at("src/plugins/x/skills/demo"), "plugins/x/skills/demo"],
      ],
    ],
    [
      "a root that holds a directory of its own name",
      "lib",
      [
        [at("lib/a/tdd"), "a/tdd"],
        [at("lib/lib/a/tdd"), "lib/a/tdd"],
        [at("lib/pdf"), "pdf"],
      ],
    ],
    [
      "a name that is the path of another skill",
      "",
      [
        [at("one", "two"), "one"],
        [at("two", "three"), "three"],
      ],
    ],
    ["one skill at the source root", "", [[at("", "whole-repo"), "whole-repo"]]],
    ["one skill at the discovery root", "tools/pdf", [[at("tools/pdf", "reader"), "reader"]]],
  ];

  test.each(trees)("selects exactly that skill: %s", async (_, root, rows) => {
    const listing = await listingWith(
      rows.map(([skill]) => skill),
      root,
    );
    for (const [{ path }, selector] of rows) {
      const selection = listing.select([selector]);
      if (selection.kind !== "selected") throw new Error(`${selector}: ${selection.kind}`);
      expect(selection.skills).toEqual([expect.objectContaining({ path, selector })]);
      // The retry command is printed from the listing that the selection came with.
      expect(selected(selection.listing, selector)).toEqual([path]);
    }
  });
});

const readsPerSkill = async (count: number): Promise<number> => {
  let reads = 0;
  const skills = Array.from({ length: count }, (_, index) => {
    const skill = at(`skills/s${index}`);
    const { path } = skill;
    Object.defineProperty(skill, "path", { enumerable: true, get: () => (reads++, path) });
    return skill;
  });
  await listingWith(skills);
  return reads / count;
};

test("opening a listing reads each skill a fixed number of times", async () => {
  expect(await readsPerSkill(800)).toBe(await readsPerSkill(400));
});

describe("the commands that add skills", () => {
  test("a plugin copy and each skill of a shared name take a command of their own", async () => {
    const listing = await listingWith([
      at("skills/demo"),
      at("skills/helper"),
      at("plugins/a/skills/twin"),
      at("plugins/b/skills/twin"),
      at("plugins/x/skills/demo"),
    ]);
    const [demo, helper, twinA, twinB] = listing.offered;
    const copy = listing.select(["plugins/x/skills/demo"]);
    if (copy.kind !== "selected") throw new Error(copy.kind);

    expect(listing.commands([])).toEqual([]);
    expect(listing.commands([demo!, helper!, twinA!, ...copy.skills])).toEqual([
      ["demo", "helper", "plugins/a/skills/twin"],
      ["plugins/x/skills/demo"],
    ]);
    const commands = listing.commands([helper!, twinA!, twinB!]);
    expect(commands).toEqual([["helper"], ["plugins/a/skills/twin"], ["plugins/b/skills/twin"]]);
    for (const typed of commands) expect(listing.select(typed).kind).toBe("selected");
  });
});

const md = (path: string, content: string): SkillFile => ({
  path,
  content: Buffer.from(content),
  mode: "100644",
});

const mentioning = (name: string, ...texts: string[]) => ({
  ...at(`skills/${name}`),
  files: texts.map((text, index) => md(index === 0 ? "SKILL.md" : `refs/${index}.md`, text)),
});

const missing = (
  listing: Listing,
  batch: ReturnType<typeof mentioning>[],
  alreadyHere: (name: string) => boolean = () => false,
) =>
  listing
    .missing(batch, alreadyHere)
    .map(({ name, skills, from, file, line }) => [
      name,
      skills.map((skill) => skill.path),
      `${from} ${file}:${line}`,
    ]);

const linkToDemo = (plugin: string) => `[it](../../plugins/${plugin}/skills/demo/SKILL.md)`;

describe("missing dependencies", () => {
  test("batch members, skills already here and repeats are left out; the first mention is cited", async () => {
    const listing = await listingWith([
      at("skills/tdd"),
      at("skills/grilling"),
      at("skills/research"),
    ]);
    const batch = [
      mentioning("a", "run /tdd then /grilling and /research"),
      mentioning("tdd", "line\nsee the `grilling` skill"),
    ];
    expect(missing(listing, batch, (name) => name === "research")).toEqual([
      ["grilling", ["skills/grilling"], "a SKILL.md:1"],
    ]);
  });

  test("a shared name in prose means every skill that has it, and a link settles which one", async () => {
    const listing = await listingWith([at("a/twin"), at("b/twin")]);
    expect(missing(listing, [mentioning("one", "Use /twin.")])).toEqual([
      ["twin", ["a/twin", "b/twin"], "one SKILL.md:1"],
    ]);
    const linked = [["twin", ["b/twin"], "one SKILL.md:1"]];
    expect(
      missing(listing, [mentioning("one", "Use /twin.", "Or [it](../../../b/twin/SKILL.md).")]),
    ).toEqual(linked);
    expect(
      missing(listing, [
        mentioning("one", "Use /twin."),
        mentioning("two", "Use [it](../../b/twin/SKILL.md)."),
      ]),
    ).toEqual(linked);
  });

  test("a name means the skills/ copy, and each link to a plugin copy is a dependency of its own", async () => {
    const listing = await listingWith([
      at("plugins/a/skills/demo"),
      at("plugins/b/skills/demo"),
      at("skills/demo"),
    ]);
    expect(
      missing(listing, [
        mentioning("one", `Use /demo or ${linkToDemo("a")}.`),
        mentioning("two", linkToDemo("b")),
      ]),
    ).toEqual([
      ["demo", ["skills/demo"], "one SKILL.md:1"],
      ["demo", ["plugins/a/skills/demo"], "one SKILL.md:1"],
      ["demo", ["plugins/b/skills/demo"], "two SKILL.md:1"],
    ]);
    expect(missing(listing, [mentioning("one", "[it](../demo/SKILL.md) or /demo")])).toEqual([
      ["demo", ["skills/demo"], "one SKILL.md:1"],
    ]);
  });
});

describe("opening a coordinate", () => {
  let tmp: string;
  let dir: string;
  const restoreEnv = captureEnv("NIKSI_HOME", "XDG_CACHE_HOME");

  beforeAll(async () => {
    tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-listing-test-")));
    process.env.NIKSI_HOME = join(tmp, "niksi-home");
    process.env.XDG_CACHE_HOME = join(tmp, "cache");
    dir = join(tmp, "workspace");
    await mkdir(join(dir, ".git"), { recursive: true });
    await makeSkill(join(dir, "skills"), "alpha");
    await makeSkill(join(dir, "skills"), "beta");
  });

  afterAll(async () => {
    restoreEnv();
    await rm(tmp, { recursive: true, force: true });
  });

  const scoped = async (typed: string, scope: "project" | "global", cwd = dir) => {
    const prev = process.cwd();
    process.chdir(cwd);
    try {
      const coordinate = parseCoordinate(typed);
      const source = sourceForCoordinate(coordinate);
      const { listing } = await openCoordinate(source, coordinate, scope);
      return { id: listing.source.id, root: listing.root, paths: offered(listing), listing };
    } finally {
      process.chdir(prev);
    }
  };

  test("both coordinates for one project skill scope to one source id and path", async () => {
    const skill = await scoped("./skills/alpha", "project");
    expect(skill).toMatchObject({ id: "local:.", root: "skills/alpha" });
    expect(skill.paths).toEqual([["skills/alpha", "alpha"]]);

    const parent = await scoped("./skills", "project");
    expect(parent).toMatchObject({ id: "local:.", root: "skills" });
    expect(parent.paths).toEqual([
      ["skills/alpha", "alpha"],
      ["skills/beta", "beta"],
    ]);
    expect(await parent.listing.source.fetchFiles(undefined, "skills/alpha")).toEqual(
      await readDirFiles(join(dir, "skills", "alpha")),
    );
  });

  test("the project root itself scopes to an empty discovery root", async () => {
    expect(await scoped(".", "project")).toMatchObject({
      id: "local:.",
      root: "",
      paths: [
        ["skills/alpha", "alpha"],
        ["skills/beta", "beta"],
      ],
    });
  });

  test("global scope and directories outside the project anchor at the filesystem root", async () => {
    const absolute = join(dir, "skills").slice(1);
    const outside = join(tmp, "outside");
    await mkdir(join(outside, ".git"), { recursive: true });
    for (const result of [
      await scoped("./skills/alpha", "global"),
      await scoped(join(dir, "skills", "alpha"), "project", outside),
    ]) {
      expect(result).toMatchObject({
        id: "local:/",
        root: `${absolute}/alpha`,
        paths: [[`${absolute}/alpha`, "alpha"]],
      });
    }
    expect(await scoped("./skills", "global")).toMatchObject({
      id: "local:/",
      root: absolute,
      paths: [
        [`${absolute}/alpha`, "alpha"],
        [`${absolute}/beta`, "beta"],
      ],
    });
  });

  test("a coordinate path that discovery misses becomes the discovery root when it holds SKILL.md", async () => {
    const repo = join(tmp, "hidden-repo");
    await makeSkill(join(repo, "cursor/skills"), "x");
    await makeSkill(join(repo, "plugin/skills"), "x");
    await makeSkill(join(repo, ".hidden/skills"), "x");
    await makeSkill(join(repo, "tools"), "pdf");
    await mkdir(join(repo, "docs"), { recursive: true });
    await writeFile(join(repo, "docs/README.md"), "docs\n");
    await initRepo(repo);
    await commitAll(repo, "init");
    const opened = async (skill: string): Promise<{ root: string; paths: string[] }> => {
      const coordinate = { repo, kind: "git" as const, skill };
      const { listing } = await openCoordinate(new GitSource(repo), coordinate, "project");
      return { root: listing.root, paths: listing.offered.map(({ path }) => path) };
    };
    const everything = ["tools/pdf", "cursor/skills/x", "plugin/skills/x"];

    expect(await opened(".hidden/skills/x")).toEqual({
      root: ".hidden/skills/x",
      paths: [".hidden/skills/x"],
    });
    for (const skill of ["tools/pdf", "pdf", "docs", ".hidden/skills"]) {
      expect(await opened(skill)).toEqual({ root: "", paths: everything });
    }
  });

  test("a branch comes back as the ref whether it follows @ or sits in a forge URL", async () => {
    const repo = join(tmp, "ref-repo");
    await makeSkill(join(repo, "skills"), "demo");
    await initRepo(repo);
    const commit = await commitAll(repo, "init");
    await $`git -C ${repo} branch feature/x`.quiet();
    const git = { repo, kind: "git" as const };
    const tree = ["feature", "x", "skills"];
    for (const [coordinate, ref, root] of [
      [{ ...git, ref: "feature/x" }, "feature/x", ""],
      [{ ...git, tree }, "feature/x", "skills"],
      [git, undefined, ""],
    ] as const) {
      const opened = await openCoordinate(new GitSource(repo), coordinate, "global");
      expect([opened.ref, opened.listing.root]).toEqual([ref, root]);
      expect(opened.listing.rev.commit).toBe(commit);
    }
  });
});

const skillAtRef = async (typed: string, skill?: string): Promise<string | undefined> => {
  const coordinate = { ...parseCoordinate(typed), ...(skill === undefined ? {} : { skill }) };
  return (await skillNamedAsRef(sourceForCoordinate(coordinate), coordinate, "project"))?.selector;
};

describe("a ref that is the name of a skill", () => {
  let tmp: string;
  let url: string;
  const restoreEnv = captureEnv("XDG_CACHE_HOME");

  beforeAll(async () => {
    tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-ref-name-test-")));
    process.env.XDG_CACHE_HOME = join(tmp, "cache");
    const repo = join(tmp, "repo");
    await mkdir(repo);
    await initRepo(repo);
    await makeSkill(join(repo, "skills"), "tdd");
    await makeSkill(join(repo, "plugins", "a", "skills"), "twin");
    await makeSkill(join(repo, "plugins", "b", "skills"), "twin");
    await commitAll(repo, "init");
    url = `file://${repo}`;
  });

  afterAll(async () => {
    restoreEnv();
    await rm(tmp, { recursive: true, force: true });
  });

  test("is found at the revision that add installs without a ref", async () => {
    expect(await skillAtRef(`${url}@tdd`)).toBe("tdd");
  });

  test("is not found when no skill, or more than one, has exactly that name", async () => {
    expect(await skillAtRef(`${url}@td`)).toBeUndefined();
    expect(await skillAtRef(`${url}@skills/tdd`)).toBeUndefined();
    expect(await skillAtRef(`${url}@twin`)).toBeUndefined();
  });

  test("is not looked for without a ref, or when the coordinate names a skill already", async () => {
    expect(await skillAtRef(url)).toBeUndefined();
    expect(await skillAtRef(`${url}@tdd`, "twin")).toBeUndefined();
  });
});
