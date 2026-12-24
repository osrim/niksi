import { expect, test } from "bun:test";
import { findMentions, missingDeps, referrersTo } from "./deps.ts";
import type { SkillFile } from "./files.ts";

const md = (path: string, content: string): SkillFile => ({
  path,
  content: Buffer.from(content),
  mode: "100644",
});

const at = (name: string) => ({ name, path: `skills/${name}` });

const KNOWN = [
  "codebase-design",
  "grilling",
  "domain-modeling",
  "tdd",
  "code-review",
  "research",
].map(at);

const names = (files: SkillFile[], self = "self"): string[] =>
  findMentions(files, at(self), KNOWN).map((r) => r.name);

test("slash idiom", () => {
  expect(names([md("SKILL.md", "Use /tdd where possible, at pre-agreed seams.")])).toEqual(["tdd"]);
});

test("backtick idiom needs the word skill nearby", () => {
  expect(names([md("SKILL.md", "see the `code-review` skill")])).toEqual(["code-review"]);
  expect(names([md("SKILL.md", "the `code-review` module handles this")])).toEqual([]);
});

test("backticked slash reference, no nearby skill word", () => {
  expect(names([md("SKILL.md", "Resolved by a `/research` **subagent**.")])).toEqual(["research"]);
});

test("a mention after a description that holds a line of three backticks still counts", () => {
  const text = "---\nname: self\ndescription: |\n  Formats code.\n  ```\n---\nUse /tdd here.\n";
  expect(names([md("SKILL.md", text)])).toEqual(["tdd"]);
});

test("a mention after a description that holds a fenced `---` still counts", () => {
  const text =
    "---\nname: self\ndescription: |\n  Formats code.\n  ```\n  ---\n  ```\n---\nUse /tdd here.\n\n```\n/research\n```\n";
  expect(names([md("SKILL.md", text)])).toContain("tdd");
});

test("a mention in a fence is an example, in the description and in the body", () => {
  const text =
    "---\nname: self\ndescription: |\n  Formats code.\n  ```\n  /tdd\n  ```\n---\nBody.\n\n```\n/research\n```\n";
  expect(names([md("SKILL.md", text)])).toEqual([]);
});

test("only names known in the repo resolve", () => {
  const text = "Write to /tmp, see /issues and /docs, run /compact, check /users/me.";
  expect(names([md("SKILL.md", text)])).toEqual([]);
});

test("path segments and closing tags are not references", () => {
  const files = [
    md("SKILL.md", "read docs/agents/tdd for details"),
    md("a.md", "</grilling>"),
    md("b.md", "notes.md/tdd"),
  ];
  expect(names(files)).toEqual([]);
});

test("self-references are skipped", () => {
  expect(names([md("SKILL.md", "re-run /tdd to restart")], "tdd")).toEqual([]);
});

test("non-markdown files are ignored", () => {
  const files = [md("agents/openai.yaml", "skills: [/tdd, /grilling, /research]")];
  expect(names(files)).toEqual([]);
});

test("deduped by name, first mention cited, sorted", () => {
  const files = [
    md("SKILL.md", "line one\nrun the `/grilling` skill\nand /tdd\nlater /grilling again"),
    md("HTML-REPORT.md", "vocabulary from the `/codebase-design` skill"),
  ];
  const refs = findMentions(files, at("self"), KNOWN);
  expect(refs.map((r) => r.name)).toEqual(["codebase-design", "grilling", "tdd"]);
  expect(refs.find((r) => r.name === "grilling")).toEqual({
    name: "grilling",
    file: "SKILL.md",
    line: 2,
  });
  expect(refs.find((r) => r.name === "codebase-design")!.file).toBe("HTML-REPORT.md");
});

test("references inside a fenced block are examples, not dependencies", () => {
  const text = ["Usage:", "", "```", "/tdd", "```", "", "then run the `grilling` skill"].join("\n");
  const refs = findMentions([md("SKILL.md", text)], at("self"), KNOWN);
  expect(refs.map((r) => r.name)).toEqual(["grilling"]);
  expect(refs[0]!.line).toBe(7);
});

test("trailing punctuation does not break the match", () => {
  expect(names([md("SKILL.md", "hand off to /tdd. Then stop.")])).toEqual(["tdd"]);
});

test("Markdown link idiom: a relative link to another skill's SKILL.md or directory", () => {
  const text =
    "intro\nRead [the workflow](../tdd/SKILL.md) first.\nSee [grilling](<../grilling/>).";
  const refs = findMentions([md("SKILL.md", text)], at("self"), KNOWN);
  expect(refs).toEqual([
    { name: "grilling", file: "SKILL.md", line: 3 },
    { name: "tdd", file: "SKILL.md", line: 2 },
  ]);
});

test("Markdown link idiom resolves the path, not the directory name", () => {
  const known = [{ name: "full-send", path: "skills/send-it" }];
  const files = [md("references/steps.md", "Follow [it](../../send-it/SKILL.md#proof).")];
  expect(findMentions(files, at("full-stop"), known).map((r) => r.name)).toEqual(["full-send"]);
  expect(names([md("SKILL.md", "[x](../full-send/SKILL.md)")])).toEqual([]);
});

test("Markdown link idiom accepts a title, a query, and a root-level skill", () => {
  const known = [{ name: "root", path: "" }, ...KNOWN];
  const files = [md("SKILL.md", '[t](../tdd/SKILL.md?v=1 "TDD")\n[r](../../SKILL.md)')];
  expect(findMentions(files, at("self"), known).map((r) => r.name)).toEqual(["root", "tdd"]);
});

test("the earliest mention in a file is cited, whatever its idiom", () => {
  const text = "line\n[the loop](../tdd/SKILL.md)\nthen /tdd and the `tdd` skill";
  expect(findMentions([md("SKILL.md", text)], at("self"), KNOWN)[0]!.line).toBe(2);
});

test("external, fenced, non-skill and self links are not mentions", () => {
  const text = [
    "[web](https://example.com/skills/tdd/SKILL.md)",
    "[ref](../tdd/references/notes.md)",
    "[absolute](/skills/tdd/SKILL.md)",
    "[me](./SKILL.md) and [me too](../self/)",
    "```",
    "[fenced](../grilling/SKILL.md)",
    "```",
  ].join("\n");
  expect(names([md("SKILL.md", text)])).toEqual([]);
});

test("Markdown reference links cite the line that uses them, not the definition", () => {
  const text = [
    "Read [the loop][tdd-ref] first.",
    "Then [Grilling][] and [Research].",
    "",
    "[TDD-Ref]: ../tdd/SKILL.md",
    "[grilling]: <../grilling/> 'Grilling'",
    "[research]: ../research/SKILL.md",
  ].join("\n");
  expect(findMentions([md("SKILL.md", text)], at("self"), KNOWN)).toEqual([
    { name: "grilling", file: "SKILL.md", line: 2 },
    { name: "research", file: "SKILL.md", line: 2 },
    { name: "tdd", file: "SKILL.md", line: 1 },
  ]);
});

test("a Markdown reference definition alone, or a use without one, is not a mention", () => {
  const text = "[tdd]: ../tdd/SKILL.md\n\nSee [grilling][nowhere] and [research].";
  expect(names([md("SKILL.md", text)])).toEqual([]);
});

test("an angle-bracket Markdown link destination may contain spaces", () => {
  const known = [{ name: "full-send", path: "skills/full send" }];
  const files = [md("SKILL.md", "Then [full-send](<../full send/SKILL.md>).")];
  expect(findMentions(files, at("full-stop"), known).map((r) => r.name)).toEqual(["full-send"]);
});

test("slash and backtick idioms inside a Markdown link destination are not mentions", () => {
  const text = [
    "[read](/tdd) and [see][g]",
    "[x](<`domain-modeling` skill.md>)",
    "",
    "[g]: /grilling",
    "[run /research](../code-review/SKILL.md)",
  ].join("\n");
  expect(findMentions([md("SKILL.md", text)], at("self"), KNOWN)).toEqual([
    { name: "code-review", file: "SKILL.md", line: 5 },
    { name: "research", file: "SKILL.md", line: 5 },
  ]);
});

test("a Markdown link to an ambiguous skill carries the linked path, even after a name mention", () => {
  const known = [
    { name: "twin", path: "a/twin", ambiguous: true },
    { name: "twin", path: "b/twin", ambiguous: true },
  ];
  expect(findMentions([md("SKILL.md", "Use /twin.")], at("self"), known)).toEqual([
    { name: "twin", file: "SKILL.md", line: 1 },
  ]);
  const files = [
    md("SKILL.md", "Use /twin."),
    md("refs/x.md", "Or [it](../../../b/twin/SKILL.md)."),
  ];
  expect(findMentions(files, at("self"), known)).toEqual([
    { name: "twin", path: "b/twin", file: "SKILL.md", line: 1 },
  ]);
  const batch = [
    { ...at("one"), files: [md("SKILL.md", "Use /twin.")] },
    { ...at("two"), files: [md("SKILL.md", "Use [it](../../b/twin/SKILL.md).")] },
  ];
  expect(missingDeps(batch, known, () => false)).toEqual([
    { name: "twin", path: "b/twin", file: "SKILL.md", line: 1, from: "one" },
  ]);
});

test("a name mention means the skills/ copy, and each link to a shadowed copy keeps its path", () => {
  const known = [
    { name: "demo", path: "plugins/a/skills/demo", shadowed: true },
    { name: "demo", path: "plugins/b/skills/demo", shadowed: true },
    { name: "demo", path: "skills/demo" },
  ];
  const files = [
    md("SKILL.md", "Use /demo."),
    md("refs/x.md", "Or [a](../../../plugins/a/skills/demo/SKILL.md)."),
    md("refs/y.md", "Or [b](../../../plugins/b/skills/demo/SKILL.md)."),
  ];
  expect(findMentions(files, at("self"), known)).toEqual([
    { name: "demo", file: "SKILL.md", line: 1 },
    { name: "demo", path: "plugins/a/skills/demo", shadowed: true, file: "refs/x.md", line: 1 },
    { name: "demo", path: "plugins/b/skills/demo", shadowed: true, file: "refs/y.md", line: 1 },
  ]);
  const batch = [
    { ...at("one"), files: [md("SKILL.md", "Use [it](../../plugins/a/skills/demo/SKILL.md).")] },
    { ...at("two"), files: [md("SKILL.md", "Use [it](../../plugins/b/skills/demo/SKILL.md).")] },
  ];
  expect(missingDeps(batch, known, () => false)).toEqual([
    {
      name: "demo",
      path: "plugins/a/skills/demo",
      shadowed: true,
      file: "SKILL.md",
      line: 1,
      from: "one",
    },
    {
      name: "demo",
      path: "plugins/b/skills/demo",
      shadowed: true,
      file: "SKILL.md",
      line: 1,
      from: "two",
    },
  ]);
  expect(findMentions([md("SKILL.md", "Use [it](../demo/SKILL.md).")], at("self"), known)).toEqual([
    { name: "demo", file: "SKILL.md", line: 1 },
  ]);
});

test("missingDeps drops batch members, skills already here and repeats; first mention wins", () => {
  const batch = [
    { ...at("a"), files: [md("SKILL.md", "run /tdd then /grilling and /research")] },
    { ...at("tdd"), files: [md("SKILL.md", "line\nsee the `grilling` skill")] },
  ];
  const missing = missingDeps(batch, KNOWN, (n) => n === "research");
  expect(missing).toEqual([{ name: "grilling", file: "SKILL.md", line: 1, from: "a" }]);
});

const SOURCE = "https://github.com/o/r";

const skill = (name: string, content: string, source = SOURCE) => ({
  ...at(name),
  source,
  files: [md("SKILL.md", content)],
});

const targets = (...leaving: string[]) =>
  leaving.map((name) => Object.assign(at(name), { source: SOURCE }));

test("referrersTo names the one survivor that references a target", () => {
  const survivors = [skill("wayfinder", "hand off to /grilling"), skill("tdd", "red, green")];
  expect(referrersTo(survivors, targets("grilling"))).toEqual(
    new Map([["grilling", ["wayfinder"]]]),
  );
});

test("referrersTo sorts several referrers", () => {
  const survivors = [
    skill("wayfinder", "hand off to /grilling"),
    skill("implement", "run the `grilling` skill first"),
  ];
  expect(referrersTo(survivors, targets("grilling"))).toEqual(
    new Map([["grilling", ["implement", "wayfinder"]]]),
  );
});

test("referrersTo ignores survivors that are themselves targets", () => {
  const survivors = [skill("tdd", "then /grilling"), skill("grilling", "then /tdd")];
  expect(referrersTo(survivors, targets("tdd", "grilling"))).toEqual(new Map());
});

test("referrersTo leaves an unreferenced target out", () => {
  const survivors = [skill("wayfinder", "hand off to /grilling")];
  expect(referrersTo(survivors, targets("grilling", "tdd"))).toEqual(
    new Map([["grilling", ["wayfinder"]]]),
  );
});

test("referrersTo ignores a survivor mentioning its own name", () => {
  expect(referrersTo([skill("tdd", "re-run /tdd")], targets("tdd"))).toEqual(new Map());
});

test("referrersTo counts only the survivors it is given", () => {
  const enabled = skill("wayfinder", "hand off to /grilling");
  const disabled = skill("implement", "run /grilling");
  expect(referrersTo([enabled, disabled], targets("grilling")).get("grilling")).toEqual([
    "implement",
    "wayfinder",
  ]);
  expect(referrersTo([enabled], targets("grilling")).get("grilling")).toEqual(["wayfinder"]);
});

test("referrersTo counts a Markdown link only from a survivor in the target's source", () => {
  const survivors = [
    skill("wayfinder", "Read [it](../grilling/SKILL.md)."),
    skill("elsewhere", "Read [it](../grilling/SKILL.md).", "https://github.com/o/other"),
  ];
  expect(referrersTo(survivors, targets("grilling"))).toEqual(
    new Map([["grilling", ["wayfinder"]]]),
  );
});

test("referrersTo matches a target without a source by name only", () => {
  const survivors = [skill("wayfinder", "Read [it](../grilling/SKILL.md) and /tdd.")];
  expect(referrersTo(survivors, [{ name: "grilling" }, { name: "tdd" }])).toEqual(
    new Map([["tdd", ["wayfinder"]]]),
  );
});
