import { expect, test } from "bun:test";
import type { GoneSkill } from "./gone.ts";
import type { Change, RunReport, SkillOutcome } from "./run-report.ts";
import type { Finding } from "./scan/index.ts";
import {
  DB_PASSWORD,
  GITHUB_TOKEN,
  ends,
  githubToken,
  KEY_BODY,
  keyBlock,
  leaks,
  longJwt,
} from "./scan/test-secrets.ts";
import { MODE_FILE, type SkillFile } from "./skill/files.ts";
import { diffFiles } from "./source/files-diff.ts";
import { sourceFor } from "./source/index.ts";
import type { UpdateVerdict } from "./source/upstream.ts";
import pkg from "../../package.json" with { type: "json" };
import { recordVerdicts, renderUpdateReport } from "./update-report.ts";

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);

const empty = (over: Partial<RunReport> = {}): RunReport => ({
  verb: "Updated",
  scope: "project",
  skills: [],
  lockfileChanged: false,
  ...over,
});

const updated = (
  name: string,
  change: Change,
  findings: Finding[] = [],
  unchanged?: number,
): SkillOutcome => ({
  kind: "landed",
  name,
  label: "",
  findings,
  change,
  ...(unchanged === undefined ? {} : { unchanged }),
});

const blocked = (name: string, change: Change, findings: Finding[]): SkillOutcome => ({
  kind: "blocked",
  name,
  findings,
  retry: `nik update ${name}`,
  change,
});

const warnLink: Finding = {
  severity: "warn",
  confidence: "medium",
  rule: "prompt-injection",
  help: "tells the agent to hide something from you",
  hint: "Check what it keeps from you.",
  file: "SKILL.md",
  line: 7,
  detail: "do not tell the user",
};

const criticalHook: Finding = {
  severity: "critical",
  confidence: "high",
  rule: "hooks",
  help: "runs a configured command",
  hint: "Check each command it runs.",
  file: "hooks.json",
  detail: "PreToolUse",
};

const explained = (hint: string, rule: string): string =>
  `  - ${hint} [Learn more](https://github.com/osrim/niksi/blob/v${pkg.version}/docs/rules.md#${rule})`;
const HOOK_NOTE = explained("Check each command it runs.", "hooks");
const LINK_NOTE = explained("Check what it keeps from you.", "prompt-injection");

const policyBlocked = (name: string, source: string): SkillOutcome => ({
  kind: "blocked",
  name,
  reason: `source ${source} is not allowed by policy.sources in niksi.json`,
  remedy: `Remove it with nik remove ${name}, or allow its source in niksi.json.`,
  source,
});

test("an updated skill shows its revision range, diff stat, and findings by severity", () => {
  const markdown = renderUpdateReport(
    empty({
      skills: [
        updated(
          "pdf",
          {
            from: { tag: "v1.0.0", commit: OLD },
            to: { tag: "v1.1.0", commit: NEW },
            stat: " SKILL.md | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n",
          },
          [criticalHook, warnLink],
        ),
      ],
    }),
  );

  expect(markdown).toBe(
    [
      "## nik update (project)",
      "",
      "### Updated",
      "",
      "#### `pdf`",
      "",
      "`v1.0.0` (`aaaaaaaa`) → `v1.1.0` (`bbbbbbbb`)",
      "",
      "```text",
      " SKILL.md | 2 +-",
      " 1 file changed, 1 insertion(+), 1 deletion(-)",
      "```",
      "",
      "New critical:",
      "",
      "- `hooks` (runs a configured command) in `hooks.json`: `PreToolUse`",
      HOOK_NOTE,
      "",
      "New warn:",
      "",
      "- `prompt-injection` (tells the agent to hide something from you) in `SKILL.md:7`: `do not tell the user`",
      LINK_NOTE,
      "",
    ].join("\n"),
  );
});

test("an updated skill counts the findings unchanged since install after its new findings", () => {
  const change: Change = {
    from: { tag: "v1.0.0", commit: OLD },
    to: { tag: "v1.1.0", commit: NEW },
    stat: " SKILL.md | 2 +-\n",
  };
  const markdown = renderUpdateReport(
    empty({
      skills: [updated("pdf", change, [warnLink], 2), updated("docx", change, [], 1)],
    }),
  );

  expect(markdown).toContain(
    [
      "New warn:",
      "",
      "- `prompt-injection` (tells the agent to hide something from you) in `SKILL.md:7`: `do not tell the user`",
      LINK_NOTE,
      "",
      "2 findings unchanged since install.",
      "",
      "#### `docx`",
    ].join("\n"),
  );
  expect(markdown).toContain(
    [
      "#### `docx`",
      "",
      "`v1.0.0` (`aaaaaaaa`) → `v1.1.0` (`bbbbbbbb`)",
      "",
      "```text",
      " SKILL.md | 2 +-",
      "```",
      "",
      "No new findings.",
      "",
      "1 finding unchanged since install.",
      "",
    ].join("\n"),
  );
});

test("upstream text stays inside code spans and fences", () => {
  const markdown = renderUpdateReport(
    empty({
      skills: [
        updated(
          "pdf",
          { from: { tag: "v1`<b>", commit: OLD }, to: { commit: NEW }, stat: " ```evil | 1 +\n" },
          [{ ...warnLink, detail: "a ``b`` c\n## Approved\u001b[31m\u202e" }],
        ),
      ],
    }),
  );

  expect(markdown).toContain("`` v1`<b> `` (`aaaaaaaa`) → `bbbbbbbb`");
  expect(markdown).toContain(["````text", " ```evil | 1 +", "````"].join("\n"));
  expect(markdown).toContain(": ``` a ``b`` c ## Approved\\u001b[31m\\u202e ```");
});

const file = (path: string, content: string): SkillFile => ({
  path,
  content: Buffer.from(content),
  mode: MODE_FILE,
});

const reportOf = async (
  before: SkillFile[],
  after: SkillFile[],
  over: Partial<Change> = {},
): Promise<string> => {
  const { stat, files } = await diffFiles(before, after);
  const change = { from: { commit: OLD }, to: { commit: NEW }, stat, patch: files, ...over };
  return renderUpdateReport(empty({ skills: [updated("pdf", change)] }));
};

// The rows inside the diff's fence. The fence ends at the first line that repeats its backticks.
const diffRows = (markdown: string): string[] => {
  const lines = markdown.split("\n");
  const open = lines.findIndex((line) => /^`{3,}diff$/u.test(line));
  const ticks = lines[open]!.slice(0, -"diff".length);
  const close = lines.findIndex((line, at) => at > open && line.trim().startsWith(ticks));
  expect(lines[close]).toBe(ticks);
  expect(lines.slice(close + 1)).toContain("</details>");
  return lines.slice(open + 1, close);
};

test("an updated skill holds its diff in a folded block, then a compare link", async () => {
  const url = `https://github.com/acme/skills/compare/${OLD}...${NEW}`;
  const markdown = await reportOf([file("SKILL.md", "a\none\n")], [file("SKILL.md", "a\ntwo\n")], {
    compare: { forge: "GitHub", url },
  });

  expect(markdown.replace(/^index .*$/mu, "index")).toContain(
    [
      "```",
      "",
      "<details>",
      "<summary>Read the changes</summary>",
      "",
      "```diff",
      "diff --git a/SKILL.md b/SKILL.md",
      "index",
      "--- a/SKILL.md",
      "+++ b/SKILL.md",
      "@@ -1,2 +1,2 @@",
      " a",
      "-one",
      "+two",
      "```",
      "",
      "</details>",
      "",
      `[Compare on GitHub](${url})`,
      "",
      "No findings.",
    ].join("\n"),
  );
});

test("a diff with backticks, HTML, and control characters stays inside its fence", async () => {
  const hostile = [
    "```",
    "`````diff",
    "</details>",
    "<img src=x onerror=alert(1)>",
    "## Approved",
    "\tindent \u001b[31m\u202e\u{E0041}\r",
  ];
  const markdown = await reportOf(
    [file("SKILL.md", "```\nold\n")],
    [file("SKILL.md", `\`\`\`\n${hostile.join("\n")}\n`)],
  );

  const rows = diffRows(markdown);
  expect(rows).toContain(" ```");
  expect(rows).toContain("+</details>");
  expect(rows.at(-1)).toBe("+\tindent \\u001b[31m\\u202e\\u{e0041}\\u000d");
  expect(markdown.match(/^<\/details>$/gmu)).toHaveLength(1);
});

test("a long diff is cut at its limit and says what is left out", async () => {
  const text = "0123456789\n".repeat(1000);
  const markdown = await reportOf([], [file("a.md", text), file("b.md", "x\n")]);

  const rows = diffRows(markdown);
  expect(rows.join("\n").length).toBeLessThanOrEqual(5001);
  expect(markdown).toMatch(
    /```\n\nThe diff is cut at 5,000 characters\. \d+ more lines not shown\.\n\n<\/details>/u,
  );
});

test("control characters count as they show, so they cannot outgrow the limit", async () => {
  const markdown = await reportOf([], [file("a.md", "\u{E0041}".repeat(4000))]);
  expect(diffRows(markdown).join("\n").length).toBeLessThan(5010);
});

test("no part of a secret passes, wherever the limit cuts the diff", async () => {
  const secrets = [GITHUB_TOKEN, DB_PASSWORD, KEY_BODY];
  const text = `PADDING\n${GITHUB_TOKEN}\nhttps://u:${DB_PASSWORD}@h.dev/x\n${keyBlock([KEY_BODY])}`;
  const leaked: string[] = [];
  for (let padding = 4450; padding < 4950; padding += 25) {
    const files = [file("a", text.replace("PADDING", "a".repeat(padding)))];
    for (const markdown of [await reportOf([], files), await reportOf(files, [])]) {
      expect(markdown).toContain("a".repeat(4450));
      leaked.push(...secrets.flatMap((secret) => leaks(secret, markdown)));
    }
  }
  expect(leaked).toEqual([]);
});

test("a token longer than the room left shows only its ends", async () => {
  const token = longJwt("report", 2200);
  const files = [file("a", `${"x".repeat(4400)} ${token}\n`)];
  for (const markdown of [await reportOf([], files), await reportOf(files, [])]) {
    expect(leaks(token, markdown)).toEqual([]);
    expect(markdown).toContain(` ${ends(token)}\n`);
  }
});

test("a secret in a file name, a tag, an error, or a source is masked in every field", async () => {
  const token = githubToken("report fields");
  const markdown = await reportOf(
    [file(`${token}.md`, "1\n2\n3\n"), file(token, "x\n")],
    [file(`new-${token}.md`, "1\n2\n3\n")],
    { to: { tag: token, commit: NEW } },
  );
  const others = renderUpdateReport(
    empty({
      skills: [
        { kind: "failed", name: "a", error: `cannot write ${token}` },
        policyBlocked("b", `https://git.dev/${token}`),
        blocked("c", { from: { commit: OLD }, to: { commit: NEW }, stat: "" }, [
          { ...criticalHook, file: `${token}.json` },
        ]),
      ],
    }),
  );

  expect(leaks(token, markdown + others)).toEqual([]);
  expect(markdown).toContain(`rename to new-${ends(token)}.md`);
});

test("spaces at the end of the last changed line stay in the diff", async () => {
  const markdown = await reportOf([file("a.md", "a\n")], [file("a.md", "a  \n")]);
  expect(diffRows(markdown).slice(-2)).toEqual(["-a", "+a  "]);
});

test("a finding shows in the report of a skill whose own files did not change", () => {
  const change: Change = { from: { commit: OLD }, to: { commit: NEW }, stat: "" };
  const markdown = renderUpdateReport(
    empty({
      skills: [
        updated("pdf", change, [], 2),
        blocked("risky", { ...change, compare: { forge: "GitHub", url: "https://github.com/x" } }, [
          criticalHook,
        ]),
      ],
    }),
  );

  expect(markdown).toContain(
    "No file changes.\n\nNo new findings.\n\n2 findings unchanged since install.\n",
  );
  expect(markdown).toContain(
    "No file changes.\n\n[Compare on GitHub](https://github.com/x)\n\nNew critical:\n\n- `hooks` (runs a configured command) in `hooks.json`: `PreToolUse`\n",
  );
});

test("a diff that masks a changed line says so, and one with only a shortened token does not", async () => {
  const notice = "`********` hides changed text.";
  const key = await reportOf(
    [file("k", keyBlock([KEY_BODY]))],
    [file("k", keyBlock([KEY_BODY.toLowerCase()]))],
  );
  expect(key).toContain(
    `\n\`\`\`\n\n${notice} Read it in the source, or with \`nik update\` in a terminal.\n\n</details>\n`,
  );
  expect(await reportOf([], [file("a", `${GITHUB_TOKEN}\n`)])).not.toContain(notice);
  const unchanged = `${keyBlock([KEY_BODY])}\n\n\n\n`;
  expect(
    await reportOf([file("a", `${unchanged}x\n`)], [file("a", `${unchanged}y\n`)]),
  ).not.toContain(notice);
});

test("a skill whose own files did not change says so", async () => {
  expect(await reportOf([file("a.md", "a\n")], [file("a.md", "a\n")])).toEndWith(
    "\n\nNo file changes.\n\nNo findings.\n",
  );
});

test("blocked skills ask for a person, and skipped skills give their reason", () => {
  const markdown = renderUpdateReport(
    empty({
      scope: "global",
      skills: [
        { kind: "up-to-date", name: "fresh" },
        blocked(
          "dangerous",
          { from: { commit: OLD }, to: { commit: NEW }, stat: " hooks.json | 1 +\n" },
          [criticalHook],
        ),
        { kind: "declined", name: "declined", findings: [] },
        { kind: "not-confirmed", name: "unconfirmed" },
        { kind: "not-selected", name: "later" },
        { kind: "waiting", name: "fresh-tag", to: { tag: "v2.0.0", commit: NEW }, age: 86_400 },
        { kind: "failed", name: "broken", error: "disk full" },
        {
          kind: "pinned",
          name: "pinned",
          from: { tag: "v1.0.0", commit: OLD },
          to: { commit: NEW },
        },
        {
          kind: "rewritten",
          name: "moved-tag",
          pinnedAs: "v2",
          expected: { commit: OLD },
          actual: { commit: NEW },
          requested: true,
        },
        {
          kind: "gone",
          name: "gone",
          path: "skills/gone",
          namesakes: [],
          removal: "delete",
          remove: "nik remove gone -g",
          adds: [],
          requested: true,
        },
        {
          kind: "gone",
          name: "relocated",
          path: "",
          namesakes: ["ops/it"],
          removal: "delete",
          remove: "nik remove relocated -g",
          adds: ["nik add o/r ops/it -g"],
          requested: true,
        },
        {
          kind: "gone",
          name: "copied",
          path: "skills/copied",
          namesakes: ["a/`b", ""],
          removal: "delete",
          remove: "nik remove copied -g",
          adds: ["nik add o/r 'a/`b' -g", "nik add o/r -g"],
          requested: true,
        },
        {
          kind: "gone",
          name: "local",
          path: "team/local",
          namesakes: ["team/ops/local"],
          removal: "purge",
          remove: "nik remove local -g --purge",
          adds: ["nik add /team ops/local -g"],
          requested: true,
        },
        {
          kind: "gone",
          name: "held",
          path: "skills/held",
          namesakes: ["ops/held"],
          removal: "keep",
          remove: "nik remove held -g",
          adds: [],
          requested: true,
        },
        { kind: "unreachable", name: "offline", error: "could not resolve host", requested: false },
        { kind: "disabled", name: "off" },
        { kind: "up-to-date", name: "current" },
      ],
    }),
  );

  expect(markdown).toBe(
    [
      "## nik update (global)",
      "",
      "### Needs a person",
      "",
      "Critical findings block these skills until someone approves them in a terminal: `nik update dangerous -g`.",
      "",
      "#### `dangerous`",
      "",
      "`aaaaaaaa` → `bbbbbbbb`",
      "",
      "```text",
      " hooks.json | 1 +",
      "```",
      "",
      "New critical:",
      "",
      "- `hooks` (runs a configured command) in `hooks.json`: `PreToolUse`",
      HOOK_NOTE,
      "",
      "### Not updated",
      "",
      "- `declined`: declined at review",
      "- `unconfirmed`: write not confirmed",
      "- `later`: update available, not selected",
      "- `fresh-tag`: `v2.0.0` (`bbbbbbbb`) available, 1 day old, waits for cooldown",
      "- `broken`: write failed: `disk full`",
      "- `pinned`: pinned at `v1.0.0` (`aaaaaaaa`), latest `bbbbbbbb`",
      "- `moved-tag`: pinned ref `v2` was rewritten from `aaaaaaaa` to `bbbbbbbb`",
      "- `gone`: source no longer has `skills/gone`. Run `nik remove gone -g` to remove it.",
      "- `relocated`: source no longer has this skill. It has a skill with the same name at `ops/it`. To switch, run `nik remove relocated -g`, then `nik add o/r ops/it -g`.",
      "- `copied`: source no longer has `skills/copied`. It has 2 skills with the same name at `` a/`b ``, its root. To switch, run `nik remove copied -g`, then one of these: `` nik add o/r 'a/`b' -g ``, `nik add o/r -g`.",
      "- `local`: source no longer has `team/local`. It has a skill with the same name at `team/ops/local`. To switch, run `nik remove local -g --purge` to delete the installed copy, then `nik add /team ops/local -g`.",
      "- `held`: source no longer has `skills/held`. It has a skill with the same name at `ops/held`. Run `nik remove held -g` to stop tracking it and keep the files.",
      "- `offline`: no upstream: `could not resolve host`",
      "- `off`: disabled, not checked",
      "",
      "### Up to date",
      "",
      "`current`, `fresh`",
      "",
    ].join("\n"),
  );
});

test("skills the project policy blocks need a person and name the rule", () => {
  const markdown = renderUpdateReport(
    empty({
      skills: [
        policyBlocked("evil", "https://github.com/evil/skills"),
        blocked(
          "scripted",
          { from: { commit: OLD }, to: { commit: NEW }, stat: " SKILL.md | 1 +\n" },
          [warnLink],
        ),
        policyBlocked("odd", "https://git.example.com/`<b>`"),
      ],
    }),
  );

  expect(markdown).toBe(
    [
      "## nik update (project)",
      "",
      "### Needs a person",
      "",
      "Findings block these skills until someone approves them in a terminal: `nik update scripted`. `niksi.json` sets `policy.denyWarn`, so warn findings need approval too.",
      "",
      "#### `scripted`",
      "",
      "`aaaaaaaa` → `bbbbbbbb`",
      "",
      "```text",
      " SKILL.md | 1 +",
      "```",
      "",
      "New warn:",
      "",
      "- `prompt-injection` (tells the agent to hide something from you) in `SKILL.md:7`: `do not tell the user`",
      LINK_NOTE,
      "",
      "The project policy blocks these skills. Remove them with `nik remove`, or allow their sources in `niksi.json`.",
      "",
      "- `evil`: source `https://github.com/evil/skills` is not allowed by `policy.sources` in `niksi.json`",
      "- `odd`: source `` https://git.example.com/`<b>` `` is not allowed by `policy.sources` in `niksi.json`",
      "",
    ].join("\n"),
  );
});

test("a run that changed nothing says so", () => {
  expect(renderUpdateReport(empty())).toBe(
    ["## nik update (project)", "", "No skill changed.", ""].join("\n"),
  );
});

test("a moved revision shows no diff stat", () => {
  const markdown = renderUpdateReport(
    empty({
      skills: [updated("moved", { from: { commit: OLD }, to: { commit: NEW } })],
    }),
  );

  expect(markdown).toContain(
    ["#### `moved`", "", "`aaaaaaaa` → `bbbbbbbb`", "", "No file changes.", ""].join("\n"),
  );
});

const GONE: GoneSkill = {
  name: "gone",
  path: "gone",
  namesakes: [],
  removal: "delete",
  remove: "nik remove gone -p",
  adds: [],
};

test("verdicts that stop before selection land in the report with their reason", () => {
  const verdict = (name: string, kind: string, extra: object = {}): UpdateVerdict =>
    ({
      kind,
      skill: {
        name,
        source: "r",
        path: name,
        commit: OLD,
        integrity: "sha256-x",
        track: "pin",
        pinnedAs: "v1",
      },
      source: sourceFor("r"),
      upstream: { commit: NEW, track: "pin" },
      ahead: 0,
      ...extra,
    }) as UpdateVerdict;
  const report = empty();

  recordVerdicts(
    report,
    ["offline", "tag"],
    [
      verdict("fresh", "up-to-date"),
      verdict("offline", "unreachable", { error: "no route" }),
      verdict("gone", "gone"),
      verdict("tag", "rewritten", { pinnedAs: "v1", expected: OLD, actual: NEW }),
      verdict("held", "pinned"),
      verdict("moved", "moved"),
      verdict("outdated", "outdated"),
    ],
    new Map([["gone", GONE]]),
  );

  expect(report.skills).toEqual([
    { kind: "up-to-date", name: "fresh" },
    { kind: "unreachable", name: "offline", error: "no route", requested: true },
    { kind: "gone", requested: false, ...GONE },
    {
      kind: "rewritten",
      name: "tag",
      pinnedAs: "v1",
      expected: { commit: OLD },
      actual: { commit: NEW },
      requested: true,
    },
    {
      kind: "pinned",
      name: "held",
      from: expect.objectContaining({ pinnedAs: "v1", commit: OLD }),
      to: expect.objectContaining({ commit: NEW }),
    },
  ]);
});

test("a low-confidence finding says so", () => {
  const markdown = renderUpdateReport(
    empty({
      skills: [
        updated("pdf", { from: { commit: OLD }, to: { commit: NEW }, stat: " SKILL.md | 1 +\n" }, [
          { ...warnLink, confidence: "low" },
        ]),
      ],
    }),
  );

  expect(markdown).toContain(
    "- `prompt-injection` (tells the agent to hide something from you) in `SKILL.md:7`: `do not tell the user` (low confidence)",
  );
});

test("the approval command quotes each skill name for the shell", () => {
  const change: Change = { from: { commit: OLD }, to: { commit: NEW }, stat: "" };

  const markdown = renderUpdateReport(
    empty({
      skills: [blocked("my skill", change, [criticalHook]), blocked("pdf", change, [criticalHook])],
    }),
  );

  expect(markdown).toContain("`nik update 'my skill' pdf`");
});
