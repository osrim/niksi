import { expect, test } from "bun:test";
import type { Change, RunReport, SkillOutcome } from "./run-report.ts";
import type { Finding } from "./scan/index.ts";
import { sourceFor } from "./source/index.ts";
import type { UpdateVerdict } from "./source/upstream.ts";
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
  help: "asks the agent to hide actions",
  file: "SKILL.md",
  line: 7,
  detail: "do not tell the user",
};

const criticalHook: Finding = {
  severity: "critical",
  confidence: "high",
  rule: "hooks",
  help: "runs a configured command",
  file: "hooks.json",
  detail: "PreToolUse",
};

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
      "",
      "New warn:",
      "",
      "- `prompt-injection` (asks the agent to hide actions) in `SKILL.md:7`: `do not tell the user`",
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
      "- `prompt-injection` (asks the agent to hide actions) in `SKILL.md:7`: `do not tell the user`",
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
        { kind: "gone", name: "gone", requested: true },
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
      "- `gone`: no longer in the source",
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
      "- `prompt-injection` (asks the agent to hide actions) in `SKILL.md:7`: `do not tell the user`",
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
  );

  expect(report.skills).toEqual([
    { kind: "up-to-date", name: "fresh" },
    { kind: "unreachable", name: "offline", error: "no route", requested: true },
    { kind: "gone", name: "gone", requested: false },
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
    "- `prompt-injection` (asks the agent to hide actions) in `SKILL.md:7`: `do not tell the user` (low confidence)",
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
