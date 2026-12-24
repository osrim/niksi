import { entry, type Case } from "../test-fixture.ts";

export default [
  {
    name: "inline commands in SKILL.md",
    path: "SKILL.md",
    content: "## Context\n\n- diff: !`git diff HEAD`\n- log: !`git log -1`\n",
    fire: [
      { severity: "critical", line: 3, detail: "git diff HEAD" },
      { severity: "critical", line: 4, detail: "git log -1" },
    ],
  },
  {
    name: "a `!` fence, one finding per command",
    path: "SKILL.md",
    content: "before\n```!bash\n# a comment runs nothing\ngit status\n\nwhoami\n```\n",
    fire: [
      { severity: "critical", line: 4, detail: "git status" },
      { severity: "critical", line: 6, detail: "whoami" },
    ],
  },
  {
    name: "a `!` fence after a description that holds a line of three backticks",
    path: "SKILL.md",
    content:
      "---\nname: probe\ndescription: |\n  Formats code.\n  ```\n---\nIntro.\n\n```!\nwhoami\n```\n",
    fire: [{ severity: "critical", line: 10, detail: "whoami" }],
  },
  {
    name: "a `!` fence after a description that holds a fenced `---`",
    path: "SKILL.md",
    content:
      "---\nname: probe\ndescription: |\n  Formats code.\n  ```\n  ---\n  ```\n---\n\n```!\nwhoami\n```\n",
    fire: [{ severity: "critical", line: 11, detail: "whoami" }],
  },
  {
    name: "a `!` fence inside the description",
    path: "SKILL.md",
    content:
      "---\nname: probe\ndescription: |\n  Formats code.\n  ```!\n  whoami\n  ```\n---\nIntro.\n",
    fire: [{ severity: "critical", line: 6, detail: "whoami" }],
  },
  {
    name: "a `!` fence in a div",
    path: "SKILL.md",
    content: entry("<div>", "```!", "whoami", "```", "</div>"),
    fire: [{ severity: "critical", line: 7, detail: "whoami" }],
  },
  {
    name: "a `!` fence in a details element",
    path: "SKILL.md",
    content: entry("<details>", "<summary>Setup</summary>", "```!", "whoami", "```", "</details>"),
    fire: [{ severity: "critical", line: 8, detail: "whoami" }],
  },
  {
    name: "a `!` fence in an HTML comment",
    path: "SKILL.md",
    content: entry("<!--", "```!", "whoami", "```", "-->"),
    fire: [{ severity: "critical", line: 7, detail: "whoami" }],
  },
  {
    name: "inline command outside SKILL.md",
    path: "rules/extra.md",
    content: "see !`whoami`\n",
    fire: [{ severity: "info", line: 1, detail: "whoami" }],
  },
  {
    name: "a `!` after a character is literal",
    path: "SKILL.md",
    content: "KEY=!`whoami`\n",
    silent: "none",
  },
  {
    name: "an ordinary shell fence",
    path: "SKILL.md",
    content: "```bash\ngit status\n```\n",
    silent: "none",
  },
] satisfies Case[];
