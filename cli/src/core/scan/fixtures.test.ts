import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { Glob } from "bun";
import { decodeText, MODE_FILE, readDirFiles, type SkillFile } from "../skill/files.ts";
import {
  runScanners,
  scanMatches,
  type Finding,
  type ScannedSkill,
  type Severity,
} from "./index.ts";
import { RULES } from "./rule-list.ts";
import { keywordMiss, PATTERN_RULES } from "./rules.ts";
import type { Case, Expected } from "./test-fixture.ts";
import { SYNTHETIC } from "./test-secrets.ts";
import { growsFaster } from "../../test-timing.ts";

const UNCLAIMED = "unclaimed";
const RANK: Record<Severity | "none", number> = { none: 0, info: 1, warn: 2, critical: 3 };

const fixtureDir = join(import.meta.dir, "fixtures");
const fixtures = await Promise.all(
  readdirSync(fixtureDir)
    .filter((name) => name.endsWith(".ts"))
    .toSorted()
    .map(async (name) => ({
      rule: name.slice(0, -".ts".length),
      cases: ((await import(join(fixtureDir, name))) as { default: Case[] }).default,
    })),
);

const skillOf = (c: Case): ScannedSkill => ({
  name: "fixture",
  files: [{ path: c.path, content: Buffer.from(c.content), mode: c.mode ?? MODE_FILE }],
});

const scanCase = (rule: string, c: Case): Finding[] =>
  runScanners(skillOf(c)).filter((f) => rule === UNCLAIMED || f.rule === rule);

const matches = (f: Finding, want: Expected, path: string): boolean =>
  f.severity === want.severity &&
  f.file === (want.file ?? path) &&
  f.line === want.line &&
  (want.detail === undefined || f.detail === want.detail);

const show = (found: Finding[]): string =>
  found.length === 0
    ? "nothing"
    : found.map((f) => `${f.severity} ${f.file}:${f.line ?? "-"} ${f.detail}`).join("; ");

const missing = (c: Case & { fire: Expected[] }, found: Finding[]): Expected[] => {
  const pool = [...found];
  return c.fire.filter((want) => {
    const index = pool.findIndex((f) => matches(f, want, c.path));
    if (index === -1) return true;
    pool.splice(index, 1);
    return false;
  });
};

test("every rule fixture fires and stays silent as stated", () => {
  const failures: string[] = [];
  const rows = [];
  for (const { rule, cases } of fixtures) {
    const row = { rule, fire: 0, silent: 0, known: 0, misses: 0, falsePositives: 0, changed: 0 };
    for (const c of cases) {
      const found = scanCase(rule, c);
      const where = `${rule}: ${c.name}${c.known ? ` (known: ${c.known})` : ""}`;
      if (c.known) row.known++;
      if ("fire" in c) {
        row.fire++;
        const lost = missing(c, found);
        if (lost.length === 0) continue;
        row.misses++;
        failures.push(`${where}: miss. Expected ${JSON.stringify(lost)}, got ${show(found)}`);
        continue;
      }
      row.silent++;
      const highest = Math.max(RANK.none, ...found.map((f) => RANK[f.severity]));
      if (c.known && highest !== RANK[c.silent]) {
        row.changed++;
        failures.push(`${where}: changed from ${c.silent}, update the case: ${show(found)}`);
      } else if (highest > RANK[c.silent]) {
        row.falsePositives++;
        failures.push(`${where}: false positive above ${c.silent}: ${show(found)}`);
      }
    }
    if (rule !== UNCLAIMED && (row.fire === 0 || row.silent === 0)) {
      failures.push(`${rule}: needs at least one fire case and one silent case`);
    }
    rows.push(row);
  }
  for (const rule of Object.keys(RULES)) {
    if (!fixtures.some((fixture) => fixture.rule === rule)) failures.push(`${rule}: no fixture`);
  }
  for (const { rule } of fixtures) {
    if (rule !== UNCLAIMED && !(rule in RULES)) failures.push(`${rule}: not a rule id`);
  }
  console.table(rows);
  expect(failures).toEqual([]);
});

const REPEATED_SIZE = 60_000;

// Shapes in which a repeated case does not match again.
const MATCH_ONCE: Record<string, string[]> = {
  // The rule judges the file, its frontmatter, or its manifest as a whole, or lists each URL once.
  "in both shapes": [
    "agent-config",
    "allowed-tools",
    "archive",
    "archive-contents",
    "binary",
    "context-fork",
    "disallowed-tools",
    "executable",
    "external-url",
    "frontmatter",
    "frontmatter-inventory",
    "hooks",
    "install-hook",
    "invalid-encoding",
    "misleading-extension",
    "skill-config",
    "skill-name",
    "suppression-comment",
    "symlink",
    "unknown-field",
    "user-invocable",
  ],
  // The match needs a line of its own.
  "on one line": ["dependency-source", "whitespace-padding"],
};

// Latin-1 keeps every byte, so a binary case repeats too.
const repeatedCases = fixtures
  .filter(({ rule }) => rule !== UNCLAIMED)
  .flatMap(({ rule, cases }) => {
    const found = cases.find((c) => "fire" in c);
    if (!found) return [];
    const text = Buffer.from(found.content).toString("latin1");
    const repeated = (unit: string) => (size: number) => ({
      ...found,
      content: Buffer.from(unit.repeat(Math.ceil(size / unit.length)), "latin1"),
    });
    return [
      { rule, shape: "on one line", make: repeated(`${text.replaceAll("\n", " ")} `) },
      { rule, shape: "on separate lines", make: repeated(`${text}\n`) },
    ];
  });

const matchCount = (rule: string, c: Case): number =>
  scanMatches(skillOf(c))
    .filter((f) => f.rule === rule)
    .reduce((count, f) => count + f.matches.length, 0);

test("a repeated fire case matches again each time, except in the shapes listed", () => {
  const once = repeatedCases
    .filter(({ rule, make }) => matchCount(rule, make(8_000)) <= 2 * matchCount(rule, make(2_000)))
    .map(({ rule, shape }) => `${rule} ${shape}`);
  const listed = [
    ...MATCH_ONCE["in both shapes"]!.flatMap((rule) => [
      `${rule} on one line`,
      `${rule} on separate lines`,
    ]),
    ...MATCH_ONCE["on one line"]!.map((rule) => `${rule} on one line`),
  ];
  expect(once.toSorted()).toEqual(listed.toSorted());
});

test.each(repeatedCases)(
  "$rule: its first fire case repeated $shape scans in linear time",
  ({ rule, make }) => {
    expect(growsFaster((size) => scanCase(rule, make(size)), REPEATED_SIZE)).toBeUndefined();
  },
);

test("no finding detail holds a synthetic secret", () => {
  const leaks = fixtures.flatMap(({ cases }) =>
    cases.flatMap((c) =>
      scanCase(UNCLAIMED, c)
        .filter((f) => SYNTHETIC.some((secret) => f.detail.includes(secret)))
        .map((f) => `${c.name}: ${f.rule}`),
    ),
  );
  expect(leaks).toEqual([]);
});

const corpus = join(import.meta.dir, "..", "..", "..", "testdata", "benign-skills");
const corpusSkills = [...new Glob("*/*/SKILL.md").scanSync(corpus)].map(dirname).toSorted();

test("the benign corpus of published skills produces no critical finding", async () => {
  const skills = corpusSkills;
  expect(skills).toHaveLength(27);
  const criticals: string[] = [];
  const counts = new Map<string, { rule: string; warn: number; info: number }>();
  for (const skill of skills) {
    const findings = runScanners({
      name: skill,
      files: await readDirFiles(join(corpus, skill)),
    });
    for (const f of findings) {
      if (f.severity === "critical") {
        criticals.push(`${skill}: ${f.rule} ${f.file}:${f.line ?? "-"} ${f.detail}`);
        continue;
      }
      const count = counts.get(f.rule) ?? { rule: f.rule, warn: 0, info: 0 };
      count[f.severity]++;
      counts.set(f.rule, count);
    }
  }
  console.table([...counts.values()].toSorted((a, b) => a.rule.localeCompare(b.rule)));
  expect(criticals).toEqual([]);
});

test("the benign corpus lists hosts, not file names or properties, as links without a scheme", async () => {
  const schemeless = new Set<string>();
  for (const skill of corpusSkills) {
    for (const f of runScanners({ name: skill, files: await readDirFiles(join(corpus, skill)) })) {
      if (f.rule === "external-url" && !f.detail.includes("://")) schemeless.add(f.detail);
    }
  }
  expect([...schemeless].toSorted()).toEqual([
    "Claude.AI",
    "Claude.ai",
    "academy.claude.com",
    "academy.claude.com/assets/data/catalog.json",
    "academy.claude.com/resources",
    "agentskills.io/specification",
    "claude.ai",
    "payments.api.com",
    "www.reportlab.com",
  ]);
});

test("the keyword pre-filter skips only files the pattern rule would not match", async () => {
  const files: SkillFile[] = [
    ...fixtures.flatMap(({ cases }) =>
      cases.map((c) => ({ path: c.path, content: Buffer.from(c.content), mode: MODE_FILE })),
    ),
    ...(await Promise.all(corpusSkills.map((skill) => readDirFiles(join(corpus, skill))))).flat(),
  ];
  let skipped = 0;
  const wrong: string[] = [];
  for (const file of files) {
    const text = decodeText(file)?.text;
    if (text === undefined) continue;
    for (const rule of PATTERN_RULES) {
      if (!keywordMiss(rule, text)) continue;
      skipped++;
      if (text.search(rule.pattern) !== -1) wrong.push(`${rule.rule}: ${file.path}`);
    }
  }
  expect(wrong).toEqual([]);
  expect(skipped).toBeGreaterThan(0);
});
