import { expect, test } from "bun:test";
import { applyCommandHelp, homePage, wrapHelp, type HelpSection } from "./help.ts";

const commandSections = (): HelpSection[] => [
  { body: "nik/0.2.0" },
  { title: "Usage", body: "  $ nik add <coordinate> [...skills]" },
  { title: "Options", body: "  -g, --global  Add globally" },
];

const titles = (sections: HelpSection[]): (string | undefined)[] => sections.map((s) => s.title);

test("description lands between usage and options", () => {
  const sections = commandSections();
  applyCommandHelp(
    sections,
    {
      description: "Fetch a repo's skills.",
      examples: ["$ nik add x/y"],
    },
    undefined,
  );
  expect(titles(sections)).toEqual([undefined, "Usage", "Description", "Options", "Examples"]);
});

test("coordinate lands between description and options", () => {
  const sections = commandSections();
  applyCommandHelp(
    sections,
    {
      description: "Fetch a repo's skills.",
      coordinate: "owner/repo[/path/to/skill][@ref]",
      examples: ["$ nik add x/y"],
    },
    undefined,
  );
  expect(titles(sections)).toEqual([
    undefined,
    "Usage",
    "Description",
    "Coordinate",
    "Options",
    "Examples",
  ]);
});

test("bodies are indented two spaces, like cac's own", () => {
  const sections = commandSections();
  applyCommandHelp(
    sections,
    {
      description: "Short.",
      coordinate: "owner/repo",
      examples: ["$ nik add x/y", "$ nik add x/y --copy"],
    },
    undefined,
  );
  expect(sections[2]!.body).toBe("  Short.");
  expect(sections[3]!.body).toBe("  owner/repo");
  expect(sections[5]!.body).toBe("  $ nik add x/y\n  $ nik add x/y --copy");
});

const OPTIONS = [
  "  -y, --yes     Skip ordinary confirmations ",
  "  --agent <id>  Agents to install to: universal, claude, opencode",
].join("\n");

test("a long option text wraps under its own column", () => {
  expect(wrapHelp(OPTIONS, 48).split("\n")).toEqual([
    "  -y, --yes     Skip ordinary confirmations",
    "  --agent <id>  Agents to install to: universal,",
    "                claude, opencode",
  ]);
});

test("in a narrow terminal, every text of the table goes below its label", () => {
  expect(wrapHelp(OPTIONS, 36).split("\n")).toEqual([
    "  -y, --yes",
    "    Skip ordinary confirmations",
    "  --agent <id>",
    "    Agents to install to: universal,",
    "    claude, opencode",
  ]);
});

test("without a terminal width, lines stay whole", () => {
  expect(wrapHelp(OPTIONS, undefined).split("\n")).toEqual([
    "  -y, --yes     Skip ordinary confirmations",
    "  --agent <id>  Agents to install to: universal, claude, opencode",
  ]);
});

test("a wrapped example stays one command when it is pasted", () => {
  const sections = commandSections();
  applyCommandHelp(
    sections,
    { description: "Short.", examples: ["$ nik update --all -y --min-release-age 7"] },
    40,
  );
  expect(sections.at(-1)!.body).toBe("  $ nik update --all -y \\\n    --min-release-age 7");
});

test.each([
  [36, " "],
  [38, "   "],
  [40, "    "],
])("at %d columns, a long path in a wrapped example stays on one line", (columns, hanging) => {
  const sections = commandSections();
  const example = "$ nik completion fish > ~/.config/fish/completions/nik.fish";
  applyCommandHelp(sections, { description: "Short.", examples: [example] }, columns);
  expect(sections.at(-1)!.body).toBe(
    `  $ nik completion fish > \\\n${hanging}~/.config/fish/completions/nik.fish`,
  );
});

test("a narrow home page keeps every command and its text", () => {
  const page = String(homePage(40));
  expect(page).toContain("  nik add owner/repo\n    Pick skills from a repository\n");
  expect(page).toEndWith("github.com/osrim/niksi\n  Docs");
});
