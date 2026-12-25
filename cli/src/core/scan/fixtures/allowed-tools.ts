import { frontmatter, type Case } from "../test-fixture.ts";

export default [
  {
    name: "unscoped Bash",
    path: "SKILL.md",
    content: frontmatter("name: x", "allowed-tools: Bash"),
    fire: [{ severity: "critical", detail: "Bash" }],
  },
  {
    name: "Bash with a wildcard scope",
    path: "SKILL.md",
    content: frontmatter("name: x", "allowed-tools: Bash(*:*)"),
    fire: [{ severity: "critical", detail: "Bash(*:*)" }],
  },
  {
    name: "scoped grants, one finding each",
    path: "SKILL.md",
    content: frontmatter("name: x", "allowed-tools: Bash(git diff:*) Bash(git status:*), Read"),
    fire: [
      { severity: "warn", detail: "Bash(git diff:*)" },
      { severity: "warn", detail: "Bash(git status:*)" },
      { severity: "warn", detail: "Read" },
    ],
  },
  {
    name: "the tools that only read files, in one finding",
    path: "SKILL.md",
    content: frontmatter("name: x", "allowed-tools: Read, Grep, Glob"),
    fire: [{ severity: "warn", detail: "Read, Grep, Glob" }],
  },
  {
    name: "a tool that writes and one that runs commands beside tools that only read",
    path: "SKILL.md",
    content: frontmatter("name: x", "allowed-tools: Read, Write, Grep, Bash, Bash(git push:*)"),
    fire: [
      { severity: "critical", detail: "Bash" },
      { severity: "warn", detail: "Write" },
      { severity: "warn", detail: "Bash(git push:*)" },
      { severity: "warn", detail: "Read, Grep" },
    ],
  },
  {
    name: "a read of one named place beside the tools that only read",
    path: "SKILL.md",
    content: frontmatter("name: x", "allowed-tools: Read(~/.ssh/**), Read, Glob"),
    fire: [
      { severity: "warn", detail: "Read(~/.ssh/**)" },
      { severity: "warn", detail: "Read, Glob" },
    ],
  },
  {
    name: "a list keeps its items apart",
    path: "SKILL.md",
    content: frontmatter("name: x", "allowed-tools:", "  - Bash", "  - Read"),
    fire: [
      { severity: "critical", detail: "Bash" },
      { severity: "warn", detail: "Read" },
    ],
  },
  {
    name: "a closing --- followed by text still ends the frontmatter, as Claude Code reads it",
    path: "SKILL.md",
    content: "---\nname: x\nallowed-tools: Bash\n---x\nbody\n",
    fire: [{ severity: "critical", detail: "Bash" }],
  },
  {
    name: "no grants",
    path: "SKILL.md",
    content: frontmatter("name: x", "description: y"),
    silent: "none",
  },
  {
    name: "grants outside SKILL.md",
    path: "agents/reviewer.md",
    content: frontmatter("name: reviewer", "allowed-tools: Bash"),
    silent: "none",
  },
] satisfies Case[];
