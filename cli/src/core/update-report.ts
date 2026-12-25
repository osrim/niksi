import { scopeFlag } from "./install/scope.ts";
import type { GoneSkill } from "./gone.ts";
import { masksChange, type FilePatch } from "./patch.ts";
import { plural } from "./plural.ts";
import { PROJECT_CONFIG_NAME } from "./project-config.ts";
import { nikCommand } from "./shell-word.ts";
import type { Blocked, Change, RunReport, SkillOutcome } from "./run-report.ts";
import { byExplanation, type Finding, type Severity } from "./scan/index.ts";
import { MASK, redact, shownPlace } from "./scan/redact.ts";
import { rulePage } from "./scan/rule-list.ts";
import { describeWaiting } from "./source/release-age.ts";
import { shortId, type Labelled } from "./source/revision.ts";
import type { UpdateVerdict } from "./source/upstream.ts";

type Reviewed = Extract<Blocked, { retry: string }>;
type Refused = Exclude<Blocked, Reviewed>;
// `install` alone keeps edits, so an update report never lists that outcome.
type NotUpdated = Exclude<SkillOutcome, { kind: "landed" | "blocked" | "up-to-date" | "kept" }>;

// Warn and critical findings are only the new ones, info findings are all of them.
const SEVERITIES: [Severity, string][] = [
  ["critical", "New critical"],
  ["warn", "New warn"],
  ["info", "Info"],
];

// Control, invisible, and line-separator characters. Tabs and newlines stay for the caller.
const HIDDEN = /(?![\t\n])[\p{Cc}\p{Cf}\u2028\u2029]/gu;

const escaped = (char: string): string => {
  const hex = char.codePointAt(0)!.toString(16);
  return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
};

const reveal = (text: string): string => text.replace(HIDDEN, escaped);

const longestRun = (text: string): number =>
  Math.max(0, ...(text.match(/`+/gu) ?? []).map((run) => run.length));

// Every name, tag, source, and error goes through here, so none of them shows a secret.
const code = (text: string): string => {
  const flat = reveal(redact(text).replace(/\r?\n/gu, " ")).replaceAll("\t", escaped);
  const ticks = "`".repeat(longestRun(flat) + 1);
  const pad = flat.includes("`") || flat.startsWith(" ") || flat.endsWith(" ") ? " " : "";
  return `${ticks}${pad}${flat}${pad}${ticks}`;
};

const fence = (text: string, language = "text"): string[] => {
  const body = reveal(text);
  const ticks = "`".repeat(Math.max(3, longestRun(body) + 1));
  return [`${ticks}${language}`, ...body.split("\n"), ticks];
};

const revision = (entry: Labelled): string => {
  const id = shortId(entry);
  const name = entry.pinnedAs ?? entry.tag;
  return name ? `${code(name)} (${code(id)})` : code(id);
};

const location = (finding: Finding): string =>
  finding.file ? ` in ${code(shownPlace(finding))}` : "";

const notes = ({ severity, confidence }: Finding, section: Severity): string => {
  const parts = [
    ...(severity === section ? [] : [severity]),
    ...(confidence === "low" ? ["low confidence"] : []),
  ];
  return parts.length > 0 ? ` (${parts.join(", ")})` : "";
};

const findingLine = (finding: Finding, section: Severity): string =>
  `- ${code(finding.rule)} (${finding.help})${location(finding)}: ${code(finding.detail)}${notes(finding, section)}`;

const explainedLines = (group: Finding[], section: Severity): string[] => {
  const { rule, hint } = group[0]!;
  return [
    ...group.map((finding) => findingLine(finding, section)),
    `  - ${hint} [Learn more](https://${rulePage(rule)})`,
  ];
};

const renderFindings = (findings: Finding[]): string[] => {
  const lines: string[] = [];
  for (const [severity, title] of SEVERITIES) {
    const bucket = findings.filter((finding) => finding.severity === severity);
    if (bucket.length > 0)
      lines.push(
        `${title}:`,
        "",
        ...byExplanation(bucket).flatMap((group) => explainedLines(group, severity)),
        "",
      );
  }
  return lines;
};

interface Reported {
  name: string;
  change?: Change;
  findings: Finding[];
  unchanged?: number;
}

const renderReviewed = (findings: Finding[], unchanged: number): string[] => [
  ...(findings.length > 0
    ? renderFindings(findings)
    : [unchanged > 0 ? "No new findings." : "No findings.", ""]),
  ...(unchanged > 0 ? [`${plural(unchanged, "finding")} unchanged since install.`, ""] : []),
];

const DIFF_LIMIT = 5000;

const patchRows = ({ header, hunks }: FilePatch): string[] =>
  [
    ...header,
    ...hunks.flatMap(({ range, lines }) => [range, ...lines.map(({ sign, text }) => sign + text)]),
  ].map(reveal);

const cutNote = (left: number): string =>
  `The diff is cut at ${DIFF_LIMIT.toLocaleString("en-US")} characters. ${left === 0 ? "The last line shown is longer." : `${plural(left, "more line")} not shown.`}`;

const MASK_NOTE = `${code(MASK)} hides changed text. Read it in the source, or with ${code("nik update")} in a terminal.`;

// The rows hold masked text, so a cut never shows part of a secret.
const renderDiff = (patch: FilePatch[]): string[] => {
  const rows = patch.flatMap(patchRows);
  const shown: string[] = [];
  let room = DIFF_LIMIT;
  for (const row of rows) {
    if (room <= 0) break;
    shown.push(
      row.length <= room ? row : `${row.slice(0, room).replace(/[\uD800-\uDBFF]$/u, "")}…`,
    );
    room -= row.length + 1;
  }
  const left = rows.length - shown.length;
  const cut = left > 0 || room < -1;
  return [
    "<details>",
    "<summary>Read the changes</summary>",
    "",
    ...fence(shown.join("\n"), "diff"),
    "",
    ...(cut ? [cutNote(left), ""] : []),
    ...(masksChange(patch) ? [MASK_NOTE, ""] : []),
    "</details>",
    "",
  ];
};

const renderCompare = ({ compare }: Change): string[] =>
  compare === undefined ? [] : [`[Compare on ${compare.forge}](${compare.url})`, ""];

const renderFiles = ({ stat = "", patch }: Change): string[] =>
  stat === ""
    ? ["No file changes.", ""]
    : [...fence(stat.trimEnd()), "", ...(patch?.length ? renderDiff(patch) : [])];

// Without a stat only the revision moved, so there was no review.
const renderChange = ({ name, change, findings, unchanged = 0 }: Reported): string[] =>
  change === undefined
    ? []
    : [
        `#### ${code(name)}`,
        "",
        `${revision(change.from)} → ${revision(change.to)}`,
        "",
        ...renderFiles(change),
        ...(change.stat === undefined
          ? []
          : [...renderCompare(change), ...renderReviewed(findings, unchanged)]),
      ];

const goneReason = ({ path, namesakes, removal, remove, adds }: GoneSkill): string => {
  const places = namesakes.map((other) => (other ? code(other) : "its root")).join(", ");
  const found = namesakes.length === 1 ? "a skill" : `${namesakes.length} skills`;
  const lost = [
    `source no longer has ${path ? code(path) : "this skill"}.`,
    ...(places ? [`It has ${found} with the same name at ${places}.`] : []),
  ].join(" ");
  if (adds.length === 0) {
    const effect = removal === "keep" ? "stop tracking it and keep the files" : "remove it";
    return `${lost} Run ${code(remove)} to ${effect}.`;
  }
  const effect = removal === "purge" ? " to delete the installed copy" : "";
  const next = adds.length === 1 ? "then" : "then one of these:";
  return `${lost} To switch, run ${code(remove)}${effect}, ${next} ${adds.map(code).join(", ")}.`;
};

const reason = (skip: NotUpdated): string => {
  switch (skip.kind) {
    case "declined":
      return "declined at review";
    case "not-confirmed":
      return "write not confirmed";
    case "not-selected":
      return "update available, not selected";
    case "gone":
      return goneReason(skip);
    case "disabled":
      return "disabled, not checked";
    case "failed":
      return `write failed: ${code(skip.error)}`;
    case "unreachable":
      return `no upstream: ${code(skip.error)}`;
    case "waiting":
      return describeWaiting(revision(skip.to), skip.age);
    case "pinned":
      return `pinned at ${revision(skip.from)}, latest ${revision(skip.to)}`;
    case "rewritten":
      return `pinned ref ${code(skip.pinnedAs)} was rewritten from ${revision(skip.expected)} to ${revision(skip.actual)}`;
  }
};

const section = (title: string, lines: string[]): string[] =>
  lines.length === 0 ? [] : [`### ${title}`, "", ...lines];

const hasCritical = ({ findings }: Reviewed): boolean =>
  findings.some((finding) => finding.severity === "critical");

const blockedIntro = (blocked: Reviewed[], scope: RunReport["scope"]): string[] => {
  const names = blocked.map((change) => change.name);
  const command = code(nikCommand("update", names, [scopeFlag(scope).trim()]));
  return [
    blocked.every(hasCritical)
      ? `Critical findings block these skills until someone approves them in a terminal: ${command}.`
      : `Findings block these skills until someone approves them in a terminal: ${command}. ${code(PROJECT_CONFIG_NAME)} sets ${code("policy.denyWarn")}, so warn findings need approval too.`,
    "",
  ];
};

const renderBlocked = (blocked: Reviewed[], scope: RunReport["scope"]): string[] =>
  blocked.length === 0 ? [] : [...blockedIntro(blocked, scope), ...blocked.flatMap(renderChange)];

const renderSourceBlocked = (refused: Refused[]): string[] =>
  refused.length === 0
    ? []
    : [
        `The project policy blocks these skills. Remove them with ${code("nik remove")}, or allow their sources in ${code(PROJECT_CONFIG_NAME)}.`,
        "",
        ...refused.map(
          ({ name, source }) =>
            `- ${code(name)}: source ${code(source)} is not allowed by ${code("policy.sources")} in ${code(PROJECT_CONFIG_NAME)}`,
        ),
        "",
      ];

const isNotUpdated = (skill: SkillOutcome): skill is NotUpdated =>
  skill.kind !== "landed" &&
  skill.kind !== "blocked" &&
  skill.kind !== "up-to-date" &&
  skill.kind !== "kept";

const renderUpdated = ({ skills }: RunReport): string[] =>
  skills.flatMap((skill) => (skill.kind === "landed" ? renderChange(skill) : []));

const renderNeedsPerson = ({ skills, scope }: RunReport): string[] => {
  const blocked = skills.filter((skill): skill is Blocked => skill.kind === "blocked");
  const reviewed = blocked.filter((skill): skill is Reviewed => "retry" in skill);
  const refused = blocked.filter((skill): skill is Refused => !("retry" in skill));
  return [...renderBlocked(reviewed, scope), ...renderSourceBlocked(refused)];
};

const renderNotUpdated = ({ skills }: RunReport): string[] => {
  const skipped = skills.filter(isNotUpdated);
  return skipped.length === 0
    ? []
    : [...skipped.map((skip) => `- ${code(skip.name)}: ${reason(skip)}`), ""];
};

const renderUpToDate = ({ skills }: RunReport): string[] => {
  const names = skills.flatMap((skill) => (skill.kind === "up-to-date" ? [skill.name] : []));
  return names.length === 0 ? [] : [names.toSorted().map(code).join(", "), ""];
};

export const renderUpdateReport = (report: RunReport): string => {
  const body = [
    ...section("Updated", renderUpdated(report)),
    ...section("Needs a person", renderNeedsPerson(report)),
    ...section("Not updated", renderNotUpdated(report)),
    ...section("Up to date", renderUpToDate(report)),
  ];
  return [
    `## nik update (${report.scope})`,
    "",
    ...(body.length === 0 ? ["No skill changed.", ""] : body),
  ].join("\n");
};

const outcomeOf = (
  verdict: UpdateVerdict,
  requested: boolean,
  gone: Map<string, GoneSkill>,
): SkillOutcome | null => {
  const { name } = verdict.skill;
  switch (verdict.kind) {
    case "unreachable":
      return { kind: "unreachable", name, error: verdict.error, requested };
    case "gone":
      return { kind: "gone", requested, ...gone.get(name)! };
    case "rewritten":
      return {
        kind: "rewritten",
        name,
        pinnedAs: verdict.pinnedAs,
        expected: { commit: verdict.expected },
        actual: { commit: verdict.actual },
        requested,
      };
    case "pinned":
      return { kind: "pinned", name, from: verdict.skill, to: verdict.upstream };
    case "up-to-date":
      return { kind: "up-to-date", name };
    case "moved":
    case "outdated":
      return null;
  }
};

export const recordVerdicts = (
  report: RunReport,
  requested: string[],
  verdicts: UpdateVerdict[],
  gone: Map<string, GoneSkill>,
): void => {
  for (const verdict of verdicts) {
    const outcome = outcomeOf(verdict, requested.includes(verdict.skill.name), gone);
    if (outcome) report.skills.push(outcome);
  }
};
