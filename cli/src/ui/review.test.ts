import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyLock, type Lockfile } from "../core/install/lockfile.ts";
import { otherScope } from "../core/install/scope.ts";
import type { AgentId } from "../core/install/agents.ts";
import { linkSkill, writeCanonical } from "../core/install/link.ts";
import { captureEnv } from "../test-env.ts";
import type { Scope } from "../core/paths.ts";
import { openRevision, type Listing } from "../core/source/listing.ts";
import { LocalSource } from "../core/source/local-source.ts";
import { makeSkill, recordedLock } from "../test-cli.ts";
import { captureOutput, setInteractive, type CapturedOutput } from "../test-output.ts";
import type { Decisions } from "./decisions.ts";
import type { ReviewOptions } from "./gate.ts";
import { reviewNewSkills, type ReviewResult } from "./review.ts";

let tmp: string;
let source: LocalSource;
let listing: Listing;
let output: CapturedOutput;
let restoreTty: () => void;
const cwd = process.cwd();
const REV = { track: "auto" } as const;
const restoreEnv = captureEnv("HOME", "NIKSI_HOME", "CLAUDE_HOME", "XDG_CONFIG_HOME");

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-review-test-")));
  await makeSkill(tmp, "primary", "Use /helper and /other.\n");
  await makeSkill(tmp, "helper", "Back to /primary.\n");
  await makeSkill(tmp, "other");
  await makeSkill(tmp, "risky", "Use /other.\n");
  await writeFile(join(tmp, "risky", "hooks.json"), "{}\n");
  await makeSkill(tmp, "needs-risky", "Use /risky.\n");
  await makeSkill(tmp, "chain-a", "Use /chain-b.\n");
  await makeSkill(tmp, "chain-b", "Use /chain-c.\n");
  await makeSkill(tmp, "chain-c");
  await makeSkill(tmp, "links-chain", "Read [the chain](../chain-a/SKILL.md) first.\n");
  await makeSkill(join(tmp, "pair-a"), "twin");
  await makeSkill(join(tmp, "pair-b"), "twin");
  await makeSkill(tmp, "links-twin", "Read [the twin](../pair-b/twin/SKILL.md).\n");
  await makeSkill(tmp, "names-twin", "Use /twin.\n");
  await makeSkill(tmp, "hub", "Use /spoke and /helper.\n");
  await makeSkill(tmp, "spoke", "Also /helper.\n");
  await makeSkill(tmp, "scripted");
  await writeFile(join(tmp, "scripted", "run.sh"), "echo hi\n");
  await chmod(join(tmp, "scripted", "run.sh"), 0o755);
  await makeSkill(tmp, "needs-gone", "Use /gone.\n");
  await makeSkill(tmp, "gone");
  source = new LocalSource(tmp);
  listing = await openRevision(source, REV);
  await rm(join(tmp, "gone"), { recursive: true });
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

beforeEach(async () => {
  const workspace = await mkdtemp(join(tmp, "workspace-"));
  const home = join(workspace, "home");
  await mkdir(join(workspace, ".git"));
  await mkdir(home);
  process.chdir(workspace);
  process.env.HOME = home;
  process.env.NIKSI_HOME = join(home, "niksi");
  process.env.CLAUDE_HOME = join(home, ".claude");
  process.env.XDG_CONFIG_HOME = join(home, ".config");
  output = captureOutput();
  restoreTty = setInteractive(true);
});

afterEach(() => {
  process.chdir(cwd);
  restoreEnv();
  output.restore();
  restoreTty();
});

interface Script {
  approve?: string[];
  pick?: string[];
}

const scripted = ({ approve = [], pick = [] }: Script = {}) => {
  const asked: string[] = [];
  const offered: string[][] = [];
  const decisions: Decisions = {
    approve: (skill) => {
      asked.push(skill.name);
      return Promise.resolve(approve.includes(skill.name));
    },
    pickDependencies: (offers) => {
      offered.push(offers.map((offer) => offer.detail ?? offer.label));
      const picked = offers.filter((offer) => pick.includes(offer.detail ?? offer.label));
      return Promise.resolve(picked.map((offer) => offer.selector));
    },
  };
  return { decisions, asked, offered };
};

interface Run {
  options?: ReviewOptions;
  lock?: Lockfile;
  scope?: Scope;
  agents?: AgentId[];
  other?: Lockfile;
  script?: Script;
}

const named = (name: string) => listing.offered.find((skill) => skill.name === name)!;

const review = async (
  selected: string[],
  { options = {}, lock, scope = "project", agents = ["claude"], other, script }: Run = {},
) => {
  const { decisions, asked, offered } = scripted(script);
  const result = await reviewNewSkills(
    {
      listing,
      selected: selected.map((name) => named(name)),
      lock: lock ?? emptyLock(),
      other: { scope: otherScope(scope), enabled: other ?? emptyLock() },
      scope,
      agents,
      options,
    },
    decisions,
  );
  return { ...summary(result), asked, offered };
};

const summary = ({ approved, declined, blocked, broken }: ReviewResult) => ({
  ...(broken.length > 0 ? { broken: broken.map(({ skill }) => skill.name) } : {}),
  approved: approved.map(({ skill }) => skill.selector),
  declined: declined.map(({ skill }) => skill.name),
  blocked: blocked.map(({ skill }) => skill.name),
});

const gatingRules = (findings: { rule: string; severity: string }[]): string[] =>
  findings.filter((finding) => finding.severity !== "info").map((finding) => finding.rule);

const recorded = (...names: string[]): Lockfile => recordedLock(source.id, ...names);

const linked = async (
  scope: Scope,
  names: string[],
  agents: AgentId[] = ["claude"],
): Promise<Lockfile> => {
  for (const name of names) {
    await writeCanonical(name, await source.fetchFiles(undefined, name), scope);
    for (const agent of agents) await linkSkill(name, scope, agent);
  }
  return recorded(...names);
};

const reviewShadowed = async (parent: string, script: Script) => {
  const repo = join(tmp, "shadowed");
  await makeSkill(join(repo, "skills"), "names-demo", "Use /demo.\n");
  await makeSkill(
    join(repo, "skills"),
    "links-demo",
    "Read [it](../../plugins/tool/skills/demo/SKILL.md).\n",
  );
  await makeSkill(join(repo, "skills"), "demo", "From skills.\n");
  await makeSkill(join(repo, "plugins/tool/skills"), "demo", "From the plugin.\n");
  const shadowedSource = new LocalSource(repo);
  const shadowing = await openRevision(shadowedSource, REV);
  const { decisions, offered } = scripted(script);
  const result = await reviewNewSkills(
    {
      listing: shadowing,
      selected: shadowing.offered.filter((skill) => skill.name === parent),
      lock: emptyLock(),
      other: { scope: "global", enabled: emptyLock() },
      scope: "project",
      agents: ["claude"],
      options: {},
    },
    decisions,
  );
  return { approved: result.approved.map(({ skill }) => skill.path), offered, repo };
};

describe("reviewNewSkills", () => {
  test("an accepted skill without mentions is approved alone", async () => {
    expect(await review(["other"])).toEqual({
      approved: ["other"],
      declined: [],
      blocked: [],
      asked: [],
      offered: [],
    });
  });

  test("a picked dependency is reviewed and added, and a cycle ends after one offer", async () => {
    const result = await review(["primary"], { script: { pick: ["helper"] } });

    expect(result.approved).toEqual(["primary", "helper"]);
    expect(result.offered).toEqual([["helper", "other"]]);
  });

  test("dependencies expand transitively", async () => {
    const result = await review(["chain-a"], { script: { pick: ["chain-b", "chain-c"] } });

    expect(result.approved).toEqual(["chain-a", "chain-b", "chain-c"]);
    expect(result.offered).toEqual([["chain-b"], ["chain-c"]]);
  });

  test("a Markdown link to another skill's SKILL.md is offered, then that skill's own dependencies", async () => {
    const result = await review(["links-chain"], {
      script: { pick: ["chain-a", "chain-b", "chain-c"] },
    });

    expect(result.approved).toEqual(["links-chain", "chain-a", "chain-b", "chain-c"]);
    expect(result.offered).toEqual([["chain-a"], ["chain-b"], ["chain-c"]]);
  });

  test("a Markdown link to an ambiguous skill offers and adds only the linked one", async () => {
    const result = await review(["links-twin"], { script: { pick: ["twin"] } });

    expect(result.approved).toEqual(["links-twin", "pair-b/twin"]);
    expect(result.offered).toEqual([["twin"]]);
  });

  test("a mention of a shared name offers each skill by its path, and adds the picked one", async () => {
    const result = await review(["names-twin"], { script: { pick: ["pair-b/twin"] } });

    expect(result.approved).toEqual(["names-twin", "pair-b/twin"]);
    expect(result.offered).toEqual([["pair-a/twin", "pair-b/twin"]]);
  });

  test("picking two skills of one name stops the run before either is reviewed", async () => {
    const exit = spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit");
    });
    try {
      const pick = ["pair-a/twin", "pair-b/twin"];
      await expect(review(["names-twin"], { script: { pick } })).rejects.toThrow("exit");
      expect(exit).toHaveBeenCalledWith(1);
      expect(output.text()).toContain(
        "Cannot install two skills named twin: pair-a/twin and pair-b/twin.",
      );
      expect(output.text()).not.toContain("Fetched 2 skills");
    } finally {
      exit.mockRestore();
    }
  });

  test("a mention is offered once, even when a later dependency repeats it", async () => {
    const result = await review(["hub"], { script: { pick: ["spoke"] } });

    expect(result.approved).toEqual(["hub", "spoke"]);
    expect(result.offered).toEqual([["helper", "spoke"]]);
  });

  test("a recorded dependency is not offered", async () => {
    const result = await review(["primary"], { lock: recorded("helper", "other") });

    expect(result.approved).toEqual(["primary"]);
    expect(result.offered).toEqual([]);
  });

  test("a dependency linked globally to the selected agent is not offered, and its scope is named", async () => {
    const result = await review(["primary"], {
      other: await linked("global", ["helper"]),
      script: { pick: ["other"] },
    });

    expect(result.approved).toEqual(["primary", "other"]);
    expect(result.offered).toEqual([["other"]]);
    expect(output.text()).toContain("primary mentions helper, recorded in global scope.");
  });

  test("a global add does not offer a dependency linked to the selected agent in the project scope", async () => {
    const result = await review(["primary"], {
      scope: "global",
      other: await linked("project", ["helper", "other"]),
    });

    expect(result.offered).toEqual([]);
    expect(output.text()).toContain("primary mentions other, recorded in project scope.");
  });

  test("without a terminal a dependency linked globally to the selected agent is left out of the add command", async () => {
    setInteractive(false);

    await review(["primary"], { other: await linked("global", ["helper"]) });

    expect(output.text()).toContain("primary mentions helper, recorded in global scope.");
    expect(output.text()).toContain(`Add it: nik add ${tmp} other --agent claude -p\n`);
  });

  test("a dependency linked globally only for another agent is still offered", async () => {
    const result = await review(["primary"], {
      other: await linked("global", ["helper"], ["universal"]),
      script: { pick: ["helper"] },
    });

    expect(result.offered).toEqual([["helper", "other"]]);
    expect(result.approved).toEqual(["primary", "helper"]);
    expect(output.text()).not.toContain("recorded in global scope");
  });

  test("an other-scope dependency must cover every selected agent", async () => {
    const result = await review(["primary"], {
      agents: ["claude", "universal"],
      other: await linked("global", ["helper"]),
    });

    expect(result.offered).toEqual([["helper", "other"]]);
  });

  test("a recorded other-scope dependency without a link is still offered", async () => {
    const result = await review(["primary"], { other: recorded("helper") });

    expect(result.offered).toEqual([["helper", "other"]]);
  });

  test("a path-copy export still offers dependencies installed for agents", async () => {
    const result = await review(["primary"], {
      agents: [],
      other: await linked("global", ["helper"]),
    });

    expect(result.offered).toEqual([["helper", "other"]]);
  });

  test("a project path copy is not available to global agents", async () => {
    const other = recorded("helper");
    Object.assign(other.skills["helper"]!, { copy: true, copyPath: "out" });
    await makeSkill(join(process.cwd(), "out"), "helper");

    const result = await review(["primary"], { scope: "global", other });

    expect(result.offered).toEqual([["helper", "other"]]);
  });

  test("a declined dependency leaves the approved parent", async () => {
    expect(await review(["needs-risky"], { script: { pick: ["risky"] } })).toEqual({
      approved: ["needs-risky"],
      declined: ["risky"],
      blocked: [],
      asked: ["risky"],
      offered: [["risky"]],
    });
  });

  test("an empty approval offers no dependencies", async () => {
    expect(await review(["risky"])).toEqual({
      approved: [],
      declined: ["risky"],
      blocked: [],
      asked: ["risky"],
      offered: [],
    });
  });

  test("without a terminal a critical skill is blocked while others pass, and mentions are only reported", async () => {
    setInteractive(false);

    const result = await review(["primary", "risky"], { options: { yes: true } });

    expect(result).toEqual({
      approved: ["primary"],
      declined: [],
      blocked: ["risky"],
      asked: [],
      offered: [],
    });
    expect(output.text()).toContain(`Add them: nik add ${tmp} helper other`);
  });

  test("a non-interactive dependency hint stays inside the discovery root", async () => {
    const collection = join(tmp, "collection");
    await makeSkill(join(collection, "plugins/x"), "parent", "Use /dependency and /outside.\n");
    await makeSkill(join(collection, "plugins/x"), "dependency");
    await makeSkill(join(collection, "plugins/y"), "outside");
    const rootedSource = new LocalSource(collection);
    const rooted = await openRevision(rootedSource, REV, "plugins/x");
    const result = await reviewNewSkills({
      listing: rooted,
      selected: rooted.offered.filter((skill) => skill.name === "parent"),
      lock: emptyLock(),
      other: { scope: "project", enabled: emptyLock() },
      scope: "global",
      agents: ["claude"],
      options: { yes: true },
    });
    expect(result.approved.map(({ skill }) => skill.name)).toEqual(["parent"]);
    expect(output.text()).toContain(
      `Add it: nik add ${join(collection, "plugins/x")} dependency --agent claude -g`,
    );
    expect(output.text()).not.toContain("mentions outside");
  });

  describe("a skills/ skill with a shadowed plugin copy", () => {
    test("a name mention offers and adds only the skills/ copy", async () => {
      const result = await reviewShadowed("names-demo", {
        approve: ["names-demo", "demo"],
        pick: ["demo"],
      });

      expect(result.approved).toEqual(["skills/names-demo", "skills/demo"]);
      expect(result.offered).toEqual([["demo"]]);
    });

    test("a link to the plugin copy is not offered, and gets its own add command", async () => {
      const result = await reviewShadowed("links-demo", {
        approve: ["links-demo", "demo"],
        pick: ["demo"],
      });

      expect(result.approved).toEqual(["skills/links-demo"]);
      expect(result.offered).toEqual([]);
      expect(output.text()).toContain(
        `Add it: nik add ${result.repo} plugins/tool/skills/demo --agent claude -p\n`,
      );
    });
  });

  test("--yes reports dependencies and accepts warn findings, but still asks about critical ones", async () => {
    const result = await review(["primary", "scripted", "risky"], {
      options: { yes: true },
      script: { approve: ["risky"] },
    });

    expect(result.approved).toEqual(["primary", "scripted", "risky"]);
    expect(result.asked).toEqual(["risky"]);
    expect(result.offered).toEqual([]);
  });

  test("without --yes a warn finding asks", async () => {
    const result = await review(["scripted"]);

    expect(result.declined).toEqual(["scripted"]);
    expect(result.asked).toEqual(["scripted"]);
  });

  test("each approved skill carries the rules of its critical findings", async () => {
    const { decisions } = scripted({ approve: ["risky"] });
    const result = await reviewNewSkills(
      {
        listing,
        selected: ["risky", "other"].map((name) => named(name)),
        lock: emptyLock(),
        other: { scope: "global", enabled: emptyLock() },
        scope: "project",
        agents: ["claude"],
        options: {},
      },
      decisions,
    );

    expect(result.approved.map(({ skill, acceptedRules }) => [skill.name, acceptedRules])).toEqual([
      ["other", []],
      ["risky", ["agent-config"]],
    ]);
  });

  test("the result keeps the findings of approved, declined, and blocked skills", async () => {
    setInteractive(false);
    const result = await reviewNewSkills({
      listing,
      selected: ["risky", "scripted"].map((name) => named(name)),
      lock: emptyLock(),
      other: { scope: "global", enabled: emptyLock() },
      scope: "project",
      agents: ["claude"],
      options: { yes: true },
    });

    expect(
      result.blocked.map(({ skill, findings }) => [skill.name, gatingRules(findings)]),
    ).toEqual([["risky", ["agent-config"]]]);
    expect(
      result.approved.map(({ skill, findings }) => [skill.name, gatingRules(findings)]),
    ).toEqual([["scripted", ["executable"]]]);
  });

  test("--dangerous-skip-critical-approval also applies to an offered dependency", async () => {
    const result = await review(["needs-risky"], {
      options: { dangerousSkipCriticalApproval: true },
      script: { pick: ["risky"] },
    });

    expect(result.approved).toEqual(["needs-risky", "risky"]);
    expect(result.asked).toEqual([]);
  });

  test("a skill that can't be read is left out, and the others are reviewed", async () => {
    expect(await review(["gone", "needs-gone"])).toMatchObject({
      broken: ["gone"],
      approved: ["needs-gone"],
    });
    expect(await review(["needs-gone"], { script: { pick: ["gone"] } })).toMatchObject({
      broken: ["gone"],
      approved: ["needs-gone"],
    });
  });
});
