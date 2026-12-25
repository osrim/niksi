import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { applySkill } from "../core/install/apply.ts";
import { emptyLock, type Lockfile } from "../core/install/lockfile.ts";
import { integrityOf } from "../core/skill/integrity.ts";
import type { SkillFile } from "../core/skill/files.ts";
import { GitSource } from "../core/source/git-source.ts";
import type { Source } from "../core/source/index.ts";
import type { ListedSkill, Listing } from "../core/source/listing.ts";
import { LocalSource } from "../core/source/local-source.ts";
import {
  groupOptionsBySource,
  pickSkillsToAdd,
  printSkills,
  skillOption,
  skillRows,
} from "./pick.ts";
import { parseWords } from "../core/command-line.ts";
import { cac } from "cac";
import * as picker from "./search-picker.ts";
import { widthOf } from "./style.ts";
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
      expect(String(option.label)).toBe("tdd");
      expect(option.detail).toBe("lib/a/t\tdd");
    }
    expect(skillOption({ skill: skill() })).not.toHaveProperty("detail");
    expect(String(skillOption({ skill: skill({ name: "t\tdd" }), held: true }).label)).toStartWith(
      "t^Idd",
    );
  });
});

describe("skillRows", () => {
  const matt = [
    ["ask-matt", "Ask which skill or flow fits your situation. A router over the skills here."],
    ["chief-of-staff", "Pursue a long-running goal in a single session by co-ordinating agents."],
    ["claude-handoff", "Hand the current conversation off to a fresh background agent."],
    ["code-review", "Review the changes since a fixed point (commit, branch, tag, or base)."],
  ].map(([name = "", description = ""]) => ({ skill: skill({ name, description }) }));

  test("in a terminal, names line up and a long description is cut", () => {
    expect(skillRows(matt, 100).map(String)).toEqual([
      "  ask-matt        Ask which skill or flow fits your situation. A router over…",
      "  chief-of-staff  Pursue a long-running goal in a single session by co-ordina…",
      "  claude-handoff  Hand the current conversation off to a fresh background age…",
      "  code-review     Review the changes since a fixed point (commit, branch, tag…",
    ]);
  });

  test("without a terminal, each skill is one row with its whole description", () => {
    const long = "Plan the work. ".repeat(400).trim();
    const rows = [
      { skill: skill({ name: "ask-matt", description: long }) },
      { skill: skill({ name: "pr", description: "One.\r\n\r\n  Two.\u2028Three.\n" }) },
    ];
    const restore = setInteractive(false);
    try {
      expect(skillRows(rows).map(String)).toEqual([
        `  ask-matt  ${long}`,
        "  pr        One. Two. Three.",
      ]);
    } finally {
      restore();
    }
  });

  test("a terminal that does not report its size still gets the cut rows", () => {
    const { isTTY, columns } = process.stdout;
    Object.assign(process.stdout, { isTTY: true, columns: 0 });
    try {
      expect(String(skillRows(matt)[0])).toEndWith("A router over…");
    } finally {
      Object.assign(process.stdout, { isTTY, columns });
    }
  });

  test("a row fits a narrow terminal, and a name is never cut", () => {
    for (const row of skillRows(matt, 50)) expect(widthOf(row)).toBeLessThanOrEqual(50);
    const [row] = skillRows([{ skill: skill({ name: "a".repeat(60), description: "Plan." }) }], 40);
    expect(String(row)).toBe(`  ${"a".repeat(60)}  Plan.`);
  });

  test("a description takes the room that a long name leaves", () => {
    const rows = [
      { skill: skill({ name: "a".repeat(30), description: "Plan the work, then do it." }) },
      { skill: skill({ name: "beta", description: "One. Twice. Three." }) },
    ];
    expect(skillRows(rows, 47).map(String)).toEqual([
      `  ${"a".repeat(30)}  Plan the wor…`,
      `  beta${" ".repeat(28)}One. Twice.…`,
    ]);
  });

  test("a row fits a terminal of 40 columns", () => {
    const { isTTY, columns } = process.stdout;
    Object.assign(process.stdout, { isTTY: true, columns: 40 });
    try {
      const rows = [
        { skill: skill({ name: "a".repeat(30) }) },
        { skill: skill({ name: "beta", description: "One. Twice. Three." }) },
      ];
      // The frame takes three columns.
      expect(skillRows(rows).map(widthOf)).toEqual([32, 37]);
    } finally {
      Object.assign(process.stdout, { isTTY, columns });
    }
  });

  test("a name that needs quotes or starts with a dash shows as the word to paste", () => {
    const rows = [
      { skill: skill({ name: "pdf", path: "one group/pdf", selector: "one group/pdf" }) },
      { skill: skill({ name: "--all", path: "skills/--all" }) },
      { skill: skill({ name: "$(id)" }) },
    ];
    expect(skillRows(rows, 80).map(String)).toEqual([
      "  'one group/pdf'",
      "  ./--all",
      "  '$(id)'",
    ]);
  });

  test("a skill without a description is its name alone", () => {
    expect(skillRows([{ skill: skill() }]).map(String)).toEqual(["  tdd"]);
  });

  test("text from the source stays on one row, with its control characters escaped", () => {
    const [row] = skillRows([
      {
        skill: skill({
          name: "a\tb",
          path: "x/a\tb",
          selector: "x/a\tb",
          description: "One.\n\u001B[2JTwo.\u202E",
        }),
      },
    ]);
    expect(String(row)).toBe("  'x/a^Ib'  One. ^[[2JTwo.<U+202E>");
  });
});

const ODD_NAMES =
  `pdf|a b| lead|trail |it's|"q"|$(id)|$HOME|\`x\`|a;b|a&b|a<b|--all|-p|-|--|--list=x|-g false
true|false|~|~root|=ls|a=b|*|?|[a]|{a,b}|#x|!x|!!|%1|@v1|+x|^x|a\\b|a\\tb|A^IB|A^JB|<U+202E>pdf|\u00E9|e\u0301|...`
    .split(/[|\n]/u)
    .concat("a|b", "A\tB", "A\nB", "\u001B[2J", "\u202Epdf", "\u{1F469}\u200D\u{1F4BB}");

const ODD_PATHS = ODD_NAMES.flatMap((odd) => [
  odd,
  `${odd}/pdf`,
  `skills/${odd}`,
  `x/${odd}/${odd}`,
  `${odd}/it's a pdf`,
]);

const parsedByShell = async (shell: string, words: string[]): Promise<string[]> => {
  const command = `printf '%s\\0' ${words.join(" ")}`;
  const child = Bun.spawn([shell, "-c", command], { stdout: "pipe" });
  return (await new Response(child.stdout).text()).split("\0").slice(0, -1);
};

const parsedByNik = (word: string): string[] => {
  const nik = cac("nik");
  nik
    .command("add <coordinate> [...skills]")
    .option("-g, --global", "")
    .option("-p, --project", "")
    .option("-a, --all", "")
    .option("--list", "")
    .option("--agent <id>", "");
  parseWords(nik, ["add", "owner/repo", word]);
  expect(nik.options).toEqual({ "--": [] });
  return nik.args.slice(1);
};

const printedLines = (listing: Listing): string[] => {
  const restore = setInteractive(false);
  const output = captureOutput();
  try {
    printSkills(listing.offered.map((item) => ({ skill: { ...item, description: "@@@" } })));
    return output.stdout().split("\n");
  } finally {
    output.restore();
    restore();
  }
};

describe("printSkills", () => {
  test("a name longer than the terminal stays in one piece", () => {
    const { isTTY, columns } = process.stdout;
    Object.assign(process.stdout, { isTTY: true, columns: 40 });
    const output = captureOutput();
    try {
      printSkills([{ skill: skill({ name: "a".repeat(60), description: "Plan." }) }]);
      expect(output.stdout()).toContain(`│    ${"a".repeat(60)}  Plan.\n`);
    } finally {
      output.restore();
      Object.assign(process.stdout, { isTTY, columns });
    }
  });

  const shells = ["sh", "bash", "zsh"].filter((name) => Bun.which(name) !== null);

  test.each(shells.flatMap((shell) => ["", "my kit"].map((root) => ({ shell, root }))))(
    "every printed word selects exactly its own skill: $shell, root '$root'",
    async ({ shell, root }) => {
      const found = ODD_PATHS.map((path) => ({
        name: basename(path),
        path: root === "" ? path : `${root}/${path}`,
      }));
      const listing = await listingWith(found, root);
      const lines = printedLines(listing);
      const words = lines
        .filter((line) => line.endsWith("  @@@"))
        .map((line) => line.slice("│    ".length, -"  @@@".length).trimEnd());

      const selected = (await parsedByShell(shell, words)).map((word) => {
        const selection = listing.select(parsedByNik(word));
        return selection.kind === "selected" ? selection.skills.map(({ path }) => path) : selection;
      });

      const typable = listing.offered.filter(({ selector }) => !/[\p{Cc}\p{Cf}]/u.test(selector));
      expect(selected).toEqual(typable.map(({ path }) => [path]));
      const left = listing.offered.length - typable.length;
      expect(left).toBe(25);
      expect(lines).toContain(
        `●  ${left} skills can't be added by name, because their paths have control characters:`,
      );
    },
  );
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
      ).rejects.toThrow("exit 1");
      expect(output.text()).toInclude("Cannot install two skills named auto: a/auto and b/auto");
    } finally {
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
    });

    const same = await pickSkillsToAdd({
      ...(await listed([only], ["adhd"])),
      lock,
      scope: "global",
      agents: ["claude"],
      options: { copy: false },
    });
    expect(same).toEqual({ skills: [], extend: [], restore: new Set() });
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

    expect(picked).toEqual({ skills: [changed], extend: [], restore: new Set() });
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
      ).rejects.toThrow("exit 1");
      return output.text();
    } finally {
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
