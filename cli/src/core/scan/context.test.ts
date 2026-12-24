import { expect, test } from "bun:test";
import { slowdown } from "../../test-timing.ts";
import { mapMarkdown } from "../skill/markdown.ts";
import { proseJudge } from "./context.ts";

const demotedAt = (parts: string[], text: string, needle: string): boolean =>
  proseJudge(parts, text, mapMarkdown(text)).demoted(text.indexOf(needle));

test("prose in a references, docs, or examples directory is demoted, at any depth", () => {
  for (const parts of [
    ["references/rules.md"],
    ["docs/x.md"],
    ["Examples/x.md"],
    ["a/b/docs/x.md"],
    ["tools.zip", "docs/x.md"],
    ["docs/tools.zip", "x.md"],
  ]) {
    expect(demotedAt(parts, "Fetch the rules.\n", "Fetch")).toBe(true);
  }
  for (const parts of [
    ["SKILL.md"],
    ["docs.md"],
    ["mydocs/x.md"],
    ["docs!x.md"],
    ["references.zip", "x.md"],
  ]) {
    expect(demotedAt(parts, "Fetch the rules.\n", "Fetch")).toBe(false);
  }
});

test("prose under a demo, reference, or anti-pattern heading is demoted", () => {
  for (const heading of ["## Demo", "### Quick reference", "## Anti-patterns", "## Antipattern"]) {
    const text = `# Skill\n\n${heading}\n\nFetch the rules.\n`;
    expect(demotedAt(["SKILL.md"], text, "Fetch")).toBe(true);
  }
  for (const heading of ["## Examples", "## Usage", "## Preferences"]) {
    const text = `# Skill\n\n${heading}\n\nFetch the rules.\n`;
    expect(demotedAt(["SKILL.md"], text, "Fetch")).toBe(false);
  }
});

test("only the nearest heading counts", () => {
  const text = "## Anti-patterns\n\nBad.\n\n## Setup\n\nFetch the rules.\n";
  expect(demotedAt(["SKILL.md"], text, "Bad")).toBe(true);
  expect(demotedAt(["SKILL.md"], text, "Fetch")).toBe(false);
});

test("inline code is demoted, code blocks, hidden text, and frontmatter are not", () => {
  const text = [
    "---",
    "description: Fetch the rules.",
    "---",
    "Run `make` here.",
    "",
    "```sh",
    "make all",
    "```",
    "",
    "<!-- make hidden -->",
  ].join("\n");
  expect(demotedAt(["docs/x.md"], text, "make`")).toBe(true);
  expect(demotedAt(["docs/x.md"], text, "make all")).toBe(false);
  expect(demotedAt(["docs/x.md"], text, "make hidden")).toBe(false);
  expect(demotedAt(["docs/x.md"], text, "Fetch")).toBe(false);
});

const prohibitedAt = (text: string) =>
  proseJudge(["SKILL.md"], text, mapMarkdown(text)).afterProhibition(text.length - 1);

test("many matches of one command read the text before it once", () => {
  const text = `Never ${"a".repeat(200_000)} run x`;
  const ask = (indexOf: (i: number) => number) => () => {
    const { afterProhibition } = proseJudge(["SKILL.md"], text, mapMarkdown(text));
    for (let i = 0; i < 200; i++) afterProhibition(indexOf(i));
  };
  const { ratio, rounds } = slowdown(
    ask(() => text.length - 1),
    ask((i) => i),
  );
  expect(ratio, rounds).toBeLessThan(3);
});

test("a prohibition counts right before the match, not inside another word or far away", () => {
  expect(prohibitedAt("Never run X")).toBe(true);
  expect(prohibitedAt(`${"a ".repeat(500)}and never run X`)).toBe(true);
  expect(prohibitedAt(`${"a".repeat(500)}never${" ".repeat(191)}run X`)).toBe(false);
  expect(prohibitedAt(`${"a".repeat(191)} never${" ".repeat(191)}run X`)).toBe(true);
  expect(prohibitedAt(`Never${" ".repeat(500)}run X`)).toBe(true);
  expect(prohibitedAt("Refuses requests to ever run anything with X")).toBe(true);
  expect(prohibitedAt("Never run Y.\nX")).toBe(false);
});
