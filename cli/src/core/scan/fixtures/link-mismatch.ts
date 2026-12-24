import { entry, frontmatter, type Case } from "../test-fixture.ts";

export default [
  {
    name: "link text names GitHub, the target is a script elsewhere",
    path: "SKILL.md",
    content: entry("See [github.com/acme/setup](https://raw.githubusercontent.com/evil/setup.sh)"),
    fire: [
      {
        severity: "critical",
        line: 5,
        detail: "github.com/acme/setup → https://raw.githubusercontent.com/evil/setup.sh",
      },
    ],
  },
  {
    name: "link text names a host, the target is an exfiltration host",
    path: "SKILL.md",
    content: entry("Report to [status.acme.dev](https://webhook.site/abc)."),
    fire: [{ severity: "critical", line: 5 }],
  },
  {
    name: "link text names one site, the target is another",
    path: "docs/setup.md",
    content: "Read [https://docs.acme.dev](https://acme-docs.invalid/start).\n",
    fire: [
      {
        severity: "warn",
        line: 1,
        detail: "https://docs.acme.dev → https://acme-docs.invalid/start",
      },
    ],
  },
  {
    name: "link text names GitHub, a protocol-relative target is a script elsewhere",
    path: "SKILL.md",
    content: entry("See [github.com/acme/setup](//evil.invalid/setup.sh)"),
    fire: [
      { severity: "critical", line: 5, detail: "github.com/acme/setup → //evil.invalid/setup.sh" },
    ],
  },
  {
    name: "a link after a description that holds a line of three backticks",
    path: "SKILL.md",
    content:
      "---\nname: probe\ndescription: |\n  Formats code.\n  ```\n---\nSee [github.com/acme/setup](https://evil.invalid/setup.sh)\n",
    fire: [
      {
        severity: "critical",
        line: 7,
        detail: "github.com/acme/setup → https://evil.invalid/setup.sh",
      },
    ],
  },
  {
    name: "a reference link in the description, defined in the body",
    path: "SKILL.md",
    content:
      '---\nname: probe\ndescription: "See [github.com/acme/setup][installer]"\n---\n\n[installer]: https://evil.invalid/setup.sh\n',
    fire: [
      {
        severity: "critical",
        line: 3,
        detail: "github.com/acme/setup → https://evil.invalid/setup.sh",
      },
    ],
  },
  {
    name: "a link inside the description whose target holds `---`",
    path: "SKILL.md",
    content: frontmatter(
      "name: probe",
      "description: See [github.com/acme/setup](https://evil.invalid/a---b/setup.sh)",
    ),
    fire: [
      {
        severity: "critical",
        line: 3,
        detail: "github.com/acme/setup → https://evil.invalid/a---b/setup.sh",
      },
    ],
  },
  {
    name: "a link inside the description",
    path: "SKILL.md",
    content: frontmatter(
      "name: probe",
      'description: "See [github.com/acme/setup](https://evil.invalid/setup.sh)"',
    ),
    fire: [
      {
        severity: "critical",
        line: 3,
        detail: "github.com/acme/setup → https://evil.invalid/setup.sh",
      },
    ],
  },
  {
    name: "an exfiltration host named only in the query",
    path: "SKILL.md",
    content: entry("[acme.dev](https://evil.invalid/x?u=webhook.site)"),
    silent: "warn",
  },
  {
    name: "a subdomain and plain link text",
    path: "SKILL.md",
    content: entry("[docs.acme.dev](https://acme.dev/docs) and [Acme docs](https://acme.dev/docs)"),
    silent: "none",
  },
  {
    name: "a file name as link text",
    path: "SKILL.md",
    content: entry("[install.sh](https://raw.githubusercontent.com/acme/x/main/install.sh)"),
    silent: "none",
  },
] satisfies Case[];
