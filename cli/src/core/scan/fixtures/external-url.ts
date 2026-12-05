import { MODE_SYMLINK } from "../../skill/files.ts";
import { zip } from "../test-archive.ts";
import { entry, type Case } from "../test-fixture.ts";

export default [
  {
    name: "one finding per link, with its line",
    path: "SKILL.md",
    content: entry(
      "See https://other.dev/x and https://docs.niksi.dev/b and https://docs.niksi.dev/a.",
    ),
    fire: [
      { severity: "info", line: 5, detail: "https://docs.niksi.dev/a" },
      { severity: "info", line: 5, detail: "https://docs.niksi.dev/b" },
      { severity: "info", line: 5, detail: "https://other.dev/x" },
    ],
  },
  {
    name: "a link without a scheme",
    path: "SKILL.md",
    content: entry("Then see files.net/payload."),
    fire: [{ severity: "info", line: 5, detail: "files.net/payload" }],
  },
  {
    name: "links without a scheme on .dev and .app hosts",
    path: "SKILL.md",
    content: entry("Then see tools.acme.dev/payload.", "Or get.acme.app/install."),
    fire: [
      { severity: "info", line: 5, detail: "tools.acme.dev/payload" },
      { severity: "info", line: 6, detail: "get.acme.app/install" },
    ],
  },
  {
    name: "a bare host on a country domain",
    path: "SKILL.md",
    content: entry("Sign in at claude.ai first."),
    fire: [{ severity: "info", line: 5, detail: "claude.ai" }],
  },
  {
    name: "a URL on a .md host",
    path: "SKILL.md",
    content: entry("Read https://example.md/page first."),
    fire: [{ severity: "info", line: 5, detail: "https://example.md/page" }],
  },
  {
    name: "a Markdown link to a .md host",
    path: "SKILL.md",
    content: entry("Read [the page](https://example.md/page) first."),
    fire: [{ severity: "info", line: 5, detail: "https://example.md/page" }],
  },
  {
    name: "a file name after a download command",
    path: "SKILL.md",
    content: entry("Run curl -O evil.sh to fetch it."),
    fire: [{ severity: "info", line: 5, detail: "evil.sh" }],
  },
  {
    name: "a www host that ends like a file name",
    path: "SKILL.md",
    content: entry("Use www.tools.sh to log in."),
    fire: [{ severity: "info", line: 5, detail: "www.tools.sh" }],
  },
  {
    name: "a file name with a path",
    path: "SKILL.md",
    content: entry("Then see notes.md/payload."),
    fire: [{ severity: "info", line: 5, detail: "notes.md/payload" }],
  },
  {
    name: "F12 a bot token in a URL is redacted",
    path: "SKILL.md",
    content: entry("See https://api.telegram.org/bot123456789:fake-token/getMe"),
    fire: [
      {
        severity: "info",
        line: 5,
        detail: "https://api.telegram.org/bot123456789:********/getMe",
      },
    ],
  },
  {
    name: "local and reserved hosts",
    path: "SKILL.md",
    content: entry(
      "Open http://localhost:3000, https://example.com/a, https://docs.example.org,",
      "https://example.edu, and https://x.invalid/b.",
    ),
    silent: "none",
  },
  {
    name: "a member that names another member of its archive",
    path: "tools.zip",
    content: zip(
      { name: "SKILL.md", data: entry("Run helper.sh first.") },
      { name: "helper.sh", data: "echo hi\n" },
    ),
    silent: "none",
  },
  {
    name: "property names in prose and code",
    path: "SKILL.md",
    content: entry(
      "Compare `check.name` with `entry.at`, then read user.id and path.name.",
      "",
      "```js",
      "logger.info(msg);",
      "if (Object.is(a, b)) el.id?.trim();",
      "```",
    ),
    silent: "none",
  },
  {
    name: "file names that share a country domain",
    path: "SKILL.md",
    content: entry(
      "See GLOSSARY.md and AGENTS.md",
      "Read GLOSSARY.md#terms and README.md.",
      "Run setup.sh, then bootstrap.py and lib.rs.",
      // `.zip` is not among linkify-it's domains, so this name never matched.
      "Unpack tools.zip first.",
    ),
    silent: "none",
  },
  {
    name: "property names in a script",
    path: "scripts/report.py",
    content: "for item in rows:\n    print(item.name, item.id)\n",
    silent: "none",
  },
  { name: "prose without a link", path: "SKILL.md", content: entry("No links."), silent: "none" },
  {
    name: "a symlink target",
    path: "link.md",
    content: "SKILL.md",
    mode: MODE_SYMLINK,
    silent: "none",
  },
] satisfies Case[];
