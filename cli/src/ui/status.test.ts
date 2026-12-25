import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sourceFor } from "../core/source/index.ts";
import type { Revision } from "../core/source/revision.ts";
import type { UpdatableVerdict, UpdateVerdict } from "../core/source/upstream.ts";
import { captureEnv } from "../test-env.ts";
import { captureOutput, type CapturedOutput } from "../test-output.ts";
import { intro } from "./prompt.ts";
import {
  checkSummary,
  describeCandidate,
  emptyScopeMessage,
  friendlySource,
  groupLabel,
  logSourceBlocked,
  reportVerdicts,
  refuseViolations,
  reportNewer,
  reportOutdated,
  reportWaiting,
  revisionRange,
} from "./status.ts";

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);

const base = (
  name = "tdd",
  over: Partial<Revision> & { source?: string } = {},
  upstream: Partial<Revision> = {},
) => ({
  skill: {
    name,
    source: "r",
    branch: "main",
    path: "skills/tdd",
    commit: OLD,
    integrity: "sha256-qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqo=",
    track: "auto" as const,
    ...over,
  },
  source: sourceFor("r"),
  upstream: { commit: NEW, branch: "main", track: "auto" as const, ...upstream },
  ahead: 2,
});

const GITHUB = { source: "https://github.com/o/r" };
const NONE = { paths: [] };

const verdict = (kind: UpdatableVerdict["kind"]): UpdatableVerdict => ({ kind, ...base() });

const withNewer = (name: string, tag = "v1.3.0"): UpdatableVerdict => ({
  kind: "outdated",
  ...base(name, { tag: "v1.1.0" }, { tag: "v1.2.0" }),
  age: 21 * 86_400,
  waiting: false,
  newer: { revision: { commit: tag, tag, track: "auto" }, dueIn: 2 * 86_400 },
});

describe("describeCandidate", () => {
  test("a moved skill is hinted no file changes", () => {
    expect(describeCandidate(verdict("moved"))).toBe("no file changes");
  });

  test("an outdated skill names its new commits and leaves the range to the group line", () => {
    expect(describeCandidate(verdict("outdated"))).toBe("2 new commits");
  });

  test("a candidate with a known age names it", () => {
    expect(describeCandidate({ ...verdict("outdated"), age: 5 * 86_400 })).toBe(
      "2 new commits, 5 days old",
    );
    expect(describeCandidate({ ...verdict("moved"), age: 7200 })).toBe(
      "no file changes, 2 hours old",
    );
  });

  test("a waiting candidate says it waits for the cooldown", () => {
    expect(describeCandidate({ kind: "outdated", ...base(), age: 86_400, waiting: true })).toBe(
      "2 new commits, 1 day old, waits for cooldown",
    );
  });

  test("a candidate with a newer release inside the cooldown names that release", () => {
    expect(describeCandidate(withNewer("tdd"))).toBe(
      "2 new commits, 21 days old, v1.3.0 waits for cooldown",
    );
  });

  test("an outdated skill without new commits says its content changed", () => {
    expect(describeCandidate({ ...verdict("outdated"), ahead: 0 })).toBe("content changed");
  });
});

describe("revisionRange", () => {
  test("tags win over commits", () => {
    expect(revisionRange({ kind: "outdated", ...base("tdd", { tag: "v1" }, { tag: "v2" }) })).toBe(
      "v1 → v2",
    );
  });

  test("a local source has no range", () => {
    const { skill, source } = base();
    const { commit: _commit, branch: _branch, ...local } = skill;
    expect(
      revisionRange({
        kind: "outdated",
        skill: local,
        source,
        upstream: { track: "auto" },
        ahead: 0,
      }),
    ).toBe("");
  });
});

describe("reportWaiting", () => {
  let output: CapturedOutput;

  beforeEach(() => {
    output = captureOutput();
  });

  afterEach(() => {
    output.restore();
  });

  test("names the upstream revision, its age, and how to update now", () => {
    const waiting: UpdatableVerdict = {
      kind: "outdated",
      ...base("tdd", { tag: "v1.0.0" }, { tag: "v2.0.0" }),
      age: 86_400,
      waiting: true,
    };
    reportWaiting(waiting, "global");
    expect(output.text()).toContain(
      "tdd: v2.0.0 available, 1 day old, waits for cooldown\n│  Run nik update tdd -g to update it now.",
    );
  });
});

describe("reportNewer", () => {
  let output: CapturedOutput;

  beforeEach(() => {
    output = captureOutput();
  });

  afterEach(() => {
    output.restore();
  });

  test("names the release that waits, when it is due, and how to take it now", () => {
    reportNewer([withNewer("tdd")], "global");
    expect(output.text()).toContain(
      "v1.3.0 waits for cooldown, due in 2 days: tdd\n│  Run nik update tdd -g to update it to v1.3.0 now.",
    );
  });

  test("skills that share the release share the line", () => {
    reportNewer(
      [withNewer("alpha"), withNewer("bravo"), withNewer("charlie", "v2.0.0"), verdict("outdated")],
      "project",
    );
    expect(output.text()).toContain(
      "v1.3.0 waits for cooldown, due in 2 days: alpha, bravo\n│  Run nik update <skill> to update one to v1.3.0 now.",
    );
    expect(output.text()).toContain("v2.0.0 waits for cooldown, due in 2 days: charlie\n");
  });

  test("prints nothing when no newer release waits", () => {
    reportNewer([verdict("outdated"), verdict("moved")], "project");
    expect(output.text()).toBe("");
  });
});

describe("friendlySource", () => {
  test.each([
    ["https://github.com/owner/repo", "owner/repo"],
    ["git@github.com:owner/repo.git", "owner/repo"],
    ["https://gitlab.com/group/repo.git", "gitlab.com/group/repo"],
    ["file:///tmp/repo", "/tmp/repo"],
  ])("%p reads as %p", (source, friendly) => {
    expect(friendlySource(source)).toBe(friendly);
  });
});

const localVerdict = (name: string): UpdatableVerdict => {
  const { skill, source } = base(name);
  const { branch: _branch, ...installed } = skill;
  return { kind: "outdated", skill: installed, source, upstream: { track: "auto" }, ahead: 0 };
};

describe("groupLabel", () => {
  test("one shared tag move is named beside the source", () => {
    const items: UpdatableVerdict[] = [
      { kind: "outdated", ...base("a", { tag: "v1" }, { tag: "v2" }) },
      { kind: "outdated", ...base("b", { tag: "v1" }, { tag: "v2" }) },
    ];
    expect(String(groupLabel("https://github.com/o/r", items))).toBe("o/r (v1 → v2)");
  });

  test("a local source prints no empty range", () => {
    const label = String(groupLabel("/tmp/src", [localVerdict("a"), localVerdict("b")]));
    expect(label).toBe("/tmp/src");
  });

  test("different revisions leave only the source", () => {
    const items: UpdatableVerdict[] = [
      { kind: "outdated", ...base("a", { tag: "v1" }, { tag: "v2" }) },
      { kind: "outdated", ...base("b", { tag: "v0" }, { tag: "v2" }) },
    ];
    expect(String(groupLabel("https://github.com/o/r", items))).toBe("o/r");
  });
});

describe("checkSummary", () => {
  test("names every outcome, worst last", () => {
    const verdicts: UpdateVerdict[] = [
      { kind: "unreachable", error: "cannot reach r", ...base("a") },
      { kind: "outdated", ...base("b") },
      { kind: "up-to-date", ...base("c") },
      { kind: "moved", ...base("d") },
    ];
    expect(checkSummary(verdicts, 0, "project")).toBe(
      "Checked 4 skills (project). 1 up to date, 1 moved, 1 outdated, 1 unreachable.",
    );
  });

  test("skills the policy left out read as N of M and blocked", () => {
    expect(checkSummary([{ kind: "up-to-date", ...base() }], 1, "project")).toBe(
      "Checked 1 of 2 skills (project). 1 up to date, 1 blocked.",
    );
  });

  test("one skill reads in the singular", () => {
    expect(checkSummary([{ kind: "up-to-date", ...base() }], 0, "global")).toBe(
      "Checked 1 skill (global). 1 up to date.",
    );
  });
});

const from = (source: string, item: UpdatableVerdict): UpdatableVerdict => ({
  ...item,
  skill: { ...item.skill, source },
});

const tagged = (name: string): UpdatableVerdict => ({
  kind: "outdated",
  ...base(name, {}, { tag: "v1.1.0" }),
  age: 9 * 86_400,
});

const movedFrom = (name: string, source: string): UpdatableVerdict =>
  from(source, { kind: "moved", ...base(name) });

const atColumns = (columns: number): (() => void) => {
  const saved = { isTTY: process.stdout.isTTY, columns: process.stdout.columns };
  process.stdout.isTTY = true;
  process.stdout.columns = columns;
  return () => {
    process.stdout.isTTY = saved.isTTY;
    process.stdout.columns = saved.columns;
  };
};

const waitingRow = (name: string): UpdatableVerdict => ({
  kind: "outdated",
  ...base(name),
  age: 600,
  waiting: true,
});

describe("reportOutdated", () => {
  let output: CapturedOutput;

  beforeEach(() => {
    output = captureOutput();
  });

  afterEach(() => {
    output.restore();
  });

  const toolkit = "https://github.com/acme/toolkit";
  const extras = "https://github.com/acme/extras";
  const tools = "https://github.com/acme/tools";

  test("outdated skills print under their sources and moved skills fold into one line", () => {
    const verdicts = [
      from(toolkit, tagged("alpha")),
      from(toolkit, tagged("beta")),
      from(extras, tagged("delta")),
      movedFrom("epsilon", toolkit),
      from(extras, { kind: "outdated", ...base("eta"), age: 600, waiting: true }),
      from(tools, tagged("gamma")),
      movedFrom("kappa", extras),
      movedFrom("lambda", tools),
      from(tools, tagged("mu")),
      from(toolkit, tagged("nu")),
      movedFrom("theta", toolkit),
      movedFrom("zeta", extras),
    ];

    reportOutdated(verdicts);

    const lines = output.text().split("\n");
    const at = (text: string): number => lines.findIndex((line) => line.endsWith(text));
    expect(lines).toContain("│  acme/toolkit");
    expect(lines).toContain("│  acme/extras");
    expect(lines).toContain("│  acme/tools");
    expect(lines).toContain("│    alpha  aaaaaaaa → v1.1.0    9 days old");
    expect(lines).toContain(
      "│    eta    aaaaaaaa → bbbbbbbb  less than an hour old, waits for cooldown",
    );
    expect(at("acme/toolkit")).toBeLessThan(at("alpha  aaaaaaaa → v1.1.0    9 days old"));
    expect(at("nu     aaaaaaaa → v1.1.0    9 days old")).toBeLessThan(at("acme/extras"));
    expect(at("acme/extras")).toBeLessThan(at("delta  aaaaaaaa → v1.1.0    9 days old"));
    expect(at("acme/tools")).toBeLessThan(at("gamma  aaaaaaaa → v1.1.0    9 days old"));
    expect(output.text()).toEndWith(
      "5 moved without file changes: epsilon, kappa, lambda, theta, zeta\n",
    );
    expect(output.text()).not.toContain("epsilon  ");
  });

  test("a row names the newer release that waits and when it is due", () => {
    reportOutdated([withNewer("tdd")]);
    expect(output.text()).toContain(
      "tdd  v1.1.0 → v1.2.0  21 days old, v1.3.0 waits for cooldown, due in 2 days",
    );
  });

  test("in an 80-column terminal, a 20-character name that waits for cooldown wraps under the age", () => {
    const name = "a-skill-named-twenty";
    const restore = atColumns(80);
    try {
      reportOutdated([waitingRow(name)]);
    } finally {
      restore();
    }

    const lines = output.text().split("\n");
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(80);
    const row = lines.findIndex((line) => line.includes(name));
    expect(lines[row]).toBe(`│    ${name}  aaaaaaaa → bbbbbbbb  less than an hour old,`);
    expect(lines[row + 1]).toBe(`│${" ".repeat(47)}waits for cooldown`);
  });

  test("piped, a long row stays on one line", () => {
    const name = "a-skill-named-twenty";
    const saved = process.stdout.isTTY;
    process.stdout.isTTY = false;
    try {
      reportOutdated([waitingRow(name)]);
    } finally {
      process.stdout.isTTY = saved;
    }

    expect(output.text().split("\n")).toContain(
      `│    ${name}  aaaaaaaa → bbbbbbbb  less than an hour old, waits for cooldown`,
    );
  });

  test("a local source with no upstream label prints no empty range", () => {
    const { skill, source } = base("mine");
    const { commit: _commit, branch: _branch, ...local } = skill;

    reportOutdated([
      {
        kind: "outdated",
        skill: { ...local, source: "local:." },
        source,
        upstream: { track: "auto" },
        ahead: 0,
      },
    ]);

    expect(output.text().split("\n")).toContain("│    mine  content changed");
    expect(output.text()).not.toContain("→");
  });

  test("a newline in a source path or a revision label stays on its row", () => {
    const { skill } = base("mine", { tag: "v1\nv2" });

    reportOutdated([
      {
        kind: "outdated",
        ...base("mine", { tag: "v1\nv2" }, { tag: "v3\tv4" }),
        skill: { ...skill, source: "local:./a\nb" },
      },
    ]);

    const lines = output.text().split("\n");
    expect(lines).toContain("│  local:./a^Jb");
    expect(lines).toContain("│    mine  v1^Jv2 → v3^Iv4");
  });
});

describe("reportVerdicts", () => {
  let output: CapturedOutput;

  beforeEach(() => {
    output = captureOutput();
  });

  afterEach(() => {
    output.restore();
  });

  test("moved, outdated, and up-to-date verdicts are returned and print nothing", () => {
    const moved: UpdateVerdict = { kind: "moved", ...base("m") };
    const outdated: UpdateVerdict = { kind: "outdated", ...base("o") };
    const upToDate: UpdateVerdict = { kind: "up-to-date", ...base("u") };

    expect(reportVerdicts([moved, outdated, upToDate], "project")).toEqual({
      moved: [moved],
      outdated: [outdated],
      upToDate: ["u"],
    });
    expect(output.text()).toBe("");
  });

  test("pinned skills fold into one line above the errors", () => {
    const verdicts: UpdateVerdict[] = [
      { kind: "gone", ...base("dropped"), namesakes: NONE },
      { kind: "pinned", ...base("alpha", { pinnedAs: "v1" }, { tag: "v2" }) },
      { kind: "pinned", ...base("bravo", { pinnedAs: "v1" }, { tag: "v2" }) },
    ];

    reportVerdicts(verdicts, "global");

    expect(
      output
        .text()
        .trimEnd()
        .split("\n")
        .filter((line) => /[a-z]/u.test(line)),
    ).toEqual([
      "●  2 pinned skills have updates: alpha, bravo. Run nik update <skill> -g to update one.",
      "■  dropped: source no longer has skills/tdd.",
      "│  Run nik remove dropped -g to remove it.",
    ]);
  });

  test("a gone skill from a local source names the project scope explicitly", () => {
    reportVerdicts(
      [{ kind: "gone", ...base(), source: sourceFor("local:/src"), namesakes: NONE }],
      "project",
    );
    expect(output.text()).toContain("Run nik remove tdd -p to remove it.");
  });

  test("a gone skill with one namesake names its path and the commands that switch to it", () => {
    reportVerdicts(
      [{ kind: "gone", ...base("tdd", GITHUB), namesakes: { paths: ["ops/tdd"] } }],
      "project",
    );
    expect(output.text()).toContain(
      [
        "tdd: source no longer has skills/tdd. It has a skill with the same name at ops/tdd.",
        "│  To switch, remove the old one, then add the new one:",
        "│    nik remove tdd -p",
        "│    nik add o/r ops/tdd -p",
      ].join("\n"),
    );
  });

  test("a gone skill with several namesakes gets one add command per path", () => {
    reportVerdicts(
      [{ kind: "gone", ...base("tdd", GITHUB), namesakes: { paths: ["", "web/tdd"] } }],
      "global",
    );
    expect(output.text()).toContain(
      [
        "It has 2 skills with the same name at its root, web/tdd.",
        "│  To switch, remove the old one, then add the one you want:",
        "│    nik remove tdd -g",
        "│    nik add o/r -g",
        "│    nik add o/r web/tdd -g",
      ].join("\n"),
    );
  });

  test.each<{ verdict: UpdateVerdict; message: string }>([
    {
      verdict: { kind: "unreachable", error: "cannot reach r", ...base() },
      message: "tdd: no upstream. cannot reach r",
    },
    {
      verdict: { kind: "gone", ...base(), namesakes: NONE },
      message: "tdd: source no longer has skills/tdd.\n│  Run nik remove tdd -g to remove it.",
    },
    {
      verdict: { kind: "gone", ...base(), source: sourceFor("local:/src"), namesakes: NONE },
      message: "tdd: source no longer has skills/tdd.\n│  Run nik remove tdd -g to remove it.",
    },
    {
      verdict: { kind: "rewritten", pinnedAs: "v1", expected: OLD, actual: NEW, ...base() },
      message:
        'tdd: pinned ref "v1" was rewritten. aaaaaaaa → bbbbbbbb.\n│  Reinstall to accept it.',
    },
    {
      verdict: { kind: "pinned", ...base("tdd", { pinnedAs: "v1" }, { tag: "v2" }) },
      message: "1 pinned skill has an update: tdd. Run nik update <skill> -g to update it.",
    },
  ])(
    "$verdict.kind prints its message and is not a candidate",
    ({ verdict: reported, message }) => {
      expect(reportVerdicts([reported], "global")).toEqual({
        moved: [],
        outdated: [],
        upToDate: [],
      });
      expect(output.text()).toContain(message);
    },
  );
});

describe("refuseViolations", () => {
  let output: CapturedOutput;

  beforeEach(() => {
    output = captureOutput();
  });

  afterEach(() => {
    output.restore();
  });

  test("names each entry and its refused source, then exits 1", () => {
    intro("nik install");
    const exit = spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exit");
    }) as typeof process.exit);
    try {
      expect(() =>
        refuseViolations(
          [
            {
              name: "grilling",
              reason:
                "source https://github.com/evil/skills is not allowed by policy.sources in niksi.json",
            },
            {
              name: "tdd",
              reason:
                "source git@gitlab.com:acme/skills.git is not allowed by policy.sources in niksi.json",
            },
          ],
          "Nothing installed.",
        ),
      ).toThrow("exit");
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      exit.mockRestore();
    }

    const text = output.text();
    expect(text).toContain(
      "grilling: source https://github.com/evil/skills is not allowed by policy.sources in niksi.json",
    );
    expect(text).toContain(
      "tdd: source git@gitlab.com:acme/skills.git is not allowed by policy.sources in niksi.json",
    );
    expect(text).toContain(
      "Nothing installed.\n│  Remove these skills with `nik remove`, or allow their sources in niksi.json.",
    );
  });

  test("no violations print nothing and continue", () => {
    refuseViolations([], "Nothing installed.");
    expect(output.text()).toBe("");
  });
});

describe("logSourceBlocked", () => {
  test.each([
    ["project", "nik remove evil -p"],
    ["global", "nik remove evil -g"],
  ] as const)("in %s scope it names the skill, the rule, and `%s`", (scope, command) => {
    const output = captureOutput();
    try {
      logSourceBlocked(
        {
          name: "evil",
          reason:
            "source https://github.com/evil/skills is not allowed by policy.sources in niksi.json",
        },
        scope,
      );
    } finally {
      output.restore();
    }

    expect(output.text()).toContain(
      `evil: source https://github.com/evil/skills is not allowed by policy.sources in niksi.json\n│  Remove it with \`${command}\`, or allow its source in niksi.json.`,
    );
  });
});

test("an unreadable lockfile in the other scope leaves the plain empty-scope message", async () => {
  const restore = captureEnv("NIKSI_HOME");
  const home = await mkdtemp(join(tmpdir(), "niksi-status-test-"));
  process.env.NIKSI_HOME = home;
  try {
    await writeFile(join(home, "niksi-lock.json"), "{not json");

    expect(await emptyScopeMessage("project")).toBe("Nothing installed (project).");
  } finally {
    restore();
    await rm(home, { recursive: true, force: true });
  }
});
