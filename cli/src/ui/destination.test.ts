import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DetectedAgent } from "../core/install/agents.ts";
import { USAGE_ERROR } from "../core/usage.ts";
import { captureEnv } from "../test-env.ts";
import { captureOutput } from "../test-output.ts";
import {
  agentRows,
  checkAgentFlag,
  chooseAgents,
  excludeChange,
  needsAgents,
  preferredAgents,
  restoreAgents,
  shadowNote,
  type AgentRow,
} from "./destination.ts";

const labels = (rows: AgentRow[]): string[] => rows.map((row) => String(row.label));
const values = (rows: AgentRow[]): string[] => rows.map((row) => row.value);

const restoreEnv = captureEnv("HOME", "CLAUDE_HOME", "XDG_CONFIG_HOME");

beforeAll(() => {
  process.env.HOME = "/fixture/home";
  delete process.env.CLAUDE_HOME;
  delete process.env.XDG_CONFIG_HOME;
});

afterAll(() => restoreEnv());

const agent = (display: string, reads: DetectedAgent["reads"]): DetectedAgent => ({
  display,
  reads,
});
const claude = agent("Claude Code", ["claude"]);
const codex = agent("Codex", ["universal"]);
const cursor = agent("Cursor", ["universal", "claude"]);
const zed = agent("Zed", ["universal"]);
const junie = agent("Junie", ["universal"]);

const OTHER = [
  "OpenCode     ~/.config/opencode/skills",
  "Kiro         ~/.kiro/skills",
  "Cline        ~/.cline/skills",
  "Qwen Code    ~/.qwen/skills",
];

test("detected rows come first, preselected first among them, and name their agents", () => {
  const picker = agentRows("global", [claude, codex, cursor], ["universal", "claude"]);
  if (picker.kind !== "grouped") throw new Error("expected groups");
  expect(labels(picker.groups.Detected)).toEqual([
    "Universal    ~/.agents/skills           Codex, Cursor",
    "Claude Code  ~/.claude/skills           Claude Code, Cursor",
  ]);
  expect(labels(picker.groups.Other)).toEqual(OTHER);
});

test("a remembered choice moves its rows to the top of the detected group", () => {
  const picker = agentRows("global", [claude, codex, cursor], ["claude"]);
  if (picker.kind !== "grouped") throw new Error("expected groups");
  expect(labels(picker.groups.Detected)).toEqual([
    "Claude Code  ~/.claude/skills           Claude Code, Cursor",
    "Universal    ~/.agents/skills           Codex, Cursor",
  ]);
  expect(values(picker.groups.Other)).toEqual(["opencode", "kiro", "cline", "qwen"]);
});

test("with no detected agent the picker is flat, in table order", () => {
  const picker = agentRows("global", [], ["claude"]);
  if (picker.kind !== "flat") throw new Error("expected flat rows");
  expect(labels(picker.rows)).toEqual([
    "Universal    ~/.agents/skills",
    "Claude Code  ~/.claude/skills",
    ...OTHER,
  ]);
});

test("project rows show the directory relative to the project root", () => {
  const picker = agentRows("project", [claude, codex], ["claude", "universal"]);
  if (picker.kind !== "grouped") throw new Error("expected groups");
  expect(labels(picker.groups.Detected)).toEqual([
    "Universal    .agents/skills    Codex",
    "Claude Code  .claude/skills    Claude Code",
  ]);
  expect(labels(picker.groups.Other)[0]).toBe("OpenCode     .opencode/skills");
});

test("the detected group holds what a detected agent reads, the rest goes to other", () => {
  const picker = agentRows("global", [claude, codex], ["universal", "claude"]);
  if (picker.kind !== "grouped") throw new Error("expected groups");
  expect(values(picker.groups.Detected)).toEqual(["universal", "claude"]);
  expect(values(picker.groups.Other)).toEqual(["opencode", "kiro", "cline", "qwen"]);
});

test("a remembered row that nothing reads sits first in detected, with no names", () => {
  const picker = agentRows("global", [claude], ["qwen"]);
  if (picker.kind !== "grouped") throw new Error("expected groups");
  expect(labels(picker.groups.Detected)).toEqual([
    "Qwen Code    ~/.qwen/skills",
    "Claude Code  ~/.claude/skills           Claude Code",
  ]);
  expect(values(picker.groups.Other)).toEqual(["universal", "opencode", "kiro", "cline"]);
});

test("a row names at most three agents and counts the rest", () => {
  const picker = agentRows("global", [codex, cursor, zed, junie], ["universal"]);
  if (picker.kind !== "grouped") throw new Error("expected groups");
  expect(labels(picker.groups.Detected)[0]).toBe(
    "Universal    ~/.agents/skills           Codex, Cursor, Zed +1",
  );
});

test("a remembered agent set takes precedence over detection in the picker", () => {
  expect(preferredAgents("global", ["opencode", "universal"], [claude])).toEqual([
    "opencode",
    "universal",
  ]);
  expect(preferredAgents("global", undefined, [codex])).toEqual(["universal"]);
  expect(preferredAgents("global", undefined, [])).toEqual(["claude"]);
});

test("the note names the install that loses, per agent's own rule", () => {
  expect(shadowNote("project", "claude")).toBe(
    "Claude Code loads that one and ignores this install.",
  );
  expect(shadowNote("global", "claude")).toBe("Claude Code loads this one and ignores that one.");
  expect(shadowNote("project", "opencode")).toBe("OpenCode loads this one and ignores that one.");
  expect(shadowNote("global", "opencode")).toBe(
    "OpenCode loads that one and ignores this install.",
  );
  expect(shadowNote("project", "universal")).toBe("which one loads is up to the agent.");
  expect(shadowNote("project", "kiro")).toBe("Kiro loads this one and ignores that one.");
  expect(shadowNote("global", "kiro")).toBe("Kiro loads that one and ignores this install.");
  expect(shadowNote("project", "qwen")).toBe("Qwen Code loads this one and ignores that one.");
  expect(shadowNote("project", "cline")).toBe("Cline loads that one and ignores this install.");
  expect(shadowNote("global", "cline")).toBe("Cline loads this one and ignores that one.");
});

const skill = {
  name: "demo",
  source: "https://github.com/o/r",
  path: "",
  integrity: "sha256-//////////////////////////////////////////8=",
  track: "auto" as const,
};

test("only a link entry without recorded agents needs agents chosen", () => {
  expect(needsAgents([skill])).toBe(true);
  expect(needsAgents([{ ...skill, agents: ["claude"] }])).toBe(false);
  expect(needsAgents([{ ...skill, copy: true, agents: ["claude"] }])).toBe(false);
  expect(needsAgents([{ ...skill, copy: true, copyPath: "skills" }])).toBe(false);
  expect(needsAgents([])).toBe(false);
});

test("an unknown --agent is a usage error, and a known one parses to its ids", () => {
  expect(checkAgentFlag(undefined)).toBeNull();
  expect(checkAgentFlag(["claude", "Claude"])).toEqual(["claude"]);
  expect(() => checkAgentFlag("nope")).toThrow("Unknown agent: nope");
  try {
    checkAgentFlag("nope");
  } catch (e) {
    expect((e as Error).name).toBe(USAGE_ERROR);
  }
});

test("restoring entries that record their agents ignores --agent with a note on stderr", async () => {
  const recorded = [{ ...skill, agents: ["claude" as const] }];
  const output = captureOutput();
  try {
    expect(await restoreAgents(recorded, { agent: "opencode" }, "project")).toEqual([]);
    expect(await restoreAgents(recorded, {}, "project")).toEqual([]);
  } finally {
    output.restore();
  }
  expect(output.text()).toBe(output.stderr());
  expect(output.stderr().match(/Ignoring --agent/gu)).toEqual(["Ignoring --agent"]);
  expect(output.stderr()).toContain(
    "●  Ignoring --agent. Every skill to restore records its destination.",
  );
});

test("the exclude line reports only the links this run hid or stopped hiding", () => {
  const kept = ".claude/skills/kept";
  expect(excludeChange([kept], [kept, ".claude/skills/a", ".agents/skills/a"])).toBe(
    "Hid 2 new links from Git (.git/info/exclude).",
  );
  expect(excludeChange([kept, ".claude/skills/a"], [kept])).toBe(
    "Stopped hiding 1 removed link from Git (.git/info/exclude).",
  );
  expect(excludeChange([kept, ".claude/skills/a"], [kept, ".claude/skills/b"])).toBe(
    "Hid 1 new link and stopped hiding 1 removed link from Git (.git/info/exclude).",
  );
  const gone = [".claude/skills/a", ".agents/skills/a"];
  expect(excludeChange([...gone, kept], [], [kept])).toBe(
    "Stopped hiding 2 removed links and 1 kept link from Git (.git/info/exclude).",
  );
  expect(excludeChange([kept], [], [kept])).toBe(
    "Stopped hiding 1 kept link from Git (.git/info/exclude).",
  );
  expect(excludeChange([kept], [kept])).toBeNull();
});

const printedBy = async (run: () => Promise<unknown>): Promise<string> => {
  const output = captureOutput();
  try {
    await run();
  } finally {
    output.restore();
  }
  return output.text();
};

// Codex detection also reads /etc/codex, which no environment variable redirects.
describe.skipIf(existsSync("/etc/codex"))("agent notes", () => {
  const cwd = process.cwd();
  const restore = captureEnv("HOME", "NIKSI_HOME", "PATH");
  let tmp: string;

  beforeAll(async () => {
    tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-destination-test-")));
    await mkdir(join(tmp, "project", ".git"), { recursive: true });
    process.chdir(join(tmp, "project"));
    process.env.HOME = join(tmp, "home");
    process.env.NIKSI_HOME = join(tmp, "niksi");
    process.env.PATH = join(tmp, "empty-bin");
  });

  afterAll(async () => {
    process.chdir(cwd);
    restore();
    await rm(tmp, { recursive: true, force: true });
  });

  test("the default agent when none is detected is information, not a warning", async () => {
    const text = await printedBy(() => chooseAgents({ yes: true }, "project"));

    expect(text).toContain("●  No agent detected. Using claude. Pass --agent to choose.");
    expect(text).not.toContain("▲");
  });

  test("an agent that reads two chosen directories is information, not a warning", async () => {
    await mkdir(join(tmp, "home", ".cursor"), { recursive: true });

    const text = await printedBy(() => chooseAgents({ agent: "universal,claude" }, "project"));

    expect(text).toContain("●  Cursor also reads .agents/skills and .claude/skills.");
    expect(text).not.toContain("▲");
  });
});
