import type { SkillFile } from "../skill/files.ts";
import { readArchives } from "./archive.ts";
import { capDetail, redact, type Span } from "./redact.ts";
import { defaultScanners, finding } from "./rules.ts";
import type { Explanation, Rule } from "./rule-list.ts";
import { gated, rank } from "./severity.ts";
import { readSkill, type SkillText } from "./skill-text.ts";

export type Severity = "info" | "warn" | "critical";

export type Confidence = "low" | "medium" | "high";

// Text a finding shows, as an excerpt around the offset `at`.
export interface Quote {
  text: string;
  at: number;
  // How long the match is, for a finding that shows only the words around it and marks it.
  length?: number;
  // The match as the file has it, for a quote that shows more or less than the match.
  phrase?: string;
  // Text that fits keeps its spacing, as a command to copy does.
  verbatim?: boolean;
}

// One place a rule matched. `text` is the matched text before redaction, so it is never shown as is.
export interface Match {
  severity: Severity;
  line?: number | undefined;
  // What `update` compares.
  text: string;
  // A second text the match rests on, compared like `text`.
  evidence?: string | undefined;
  // A prohibition governs the match.
  quiet?: boolean;
  // What the finding quotes when it is not `text`.
  quote?: Quote;
  // The command that completes the match, quoted after it with its line.
  run?: { line: number; quote: Quote };
  // The finding's own wording, for a rule that quotes nothing.
  detail?: string;
  // When they differ from the rule's own.
  explanation?: Explanation;
  confidence?: Confidence;
}

// What one kind of match adds to a finding, for a reader only.
export interface Kind extends Explanation {
  severity: Severity;
  confidence?: Confidence;
  line?: number;
  detail: string;
  phrase?: Span;
}

export interface Finding {
  severity: Severity;
  confidence: Confidence;
  rule: Rule;
  help: string;
  hint: string;
  file?: string;
  line?: number;
  detail: string;
  // Where the matched phrase is in `detail`.
  phrase?: Span;
  // The match without the words around it, when `detail` shows some.
  matched?: string;
  // Each kind of match, when the rule found several. The finding itself is their strongest, and it
  // alone decides, counts, and is accepted.
  kinds?: Kind[];
  accepted?: true;
  deniedBy?: "policy.denyWarn";
  // Every match of the rule in the file. Only `scanMatches` keeps it.
  matches?: Match[];
}

// What a rule reports for one file.
export type Detected = Pick<
  Finding,
  "severity" | "line" | "detail" | "phrase" | "matched" | "kinds" | "matches"
>;

export interface ScannedSkill {
  name: string;
  files: SkillFile[];
}

export type Scanner = (skill: SkillText) => Finding[];

export const CRITICAL_EXIT = 3;

export const criticalRules = (findings: Finding[]): Rule[] =>
  [
    ...new Set(
      findings.filter((found) => found.severity === "critical").map((found) => found.rule),
    ),
  ].toSorted();

export const markAccepted = (findings: Finding[], acceptedRules: readonly string[]): Finding[] =>
  findings.map((found) =>
    found.severity === "critical" && acceptedRules.includes(found.rule)
      ? { ...found, accepted: true }
      : found,
  );

export const deniedWarn = (found: Finding, denyWarn: boolean | undefined): boolean =>
  denyWarn === true && found.severity === "warn";

export const markDenyWarn = (findings: Finding[], denyWarn: boolean | undefined): Finding[] =>
  findings.map((found) =>
    deniedWarn(found, denyWarn) ? { ...found, deniedBy: "policy.denyWarn" } : found,
  );

// A finding as a reader sees it: once for each kind.
const shownAs = (found: Finding): Finding[] => {
  const { kinds, phrase: _phrase, line: _line, ...shared } = found;
  return kinds?.map((kind) => Object.assign({}, shared, kind)) ?? [found];
};

// A finding without what only a reader needs.
export const factsOf = ({
  hint: _hint,
  phrase: _phrase,
  matched: _matched,
  kinds: _kinds,
  ...facts
}: Finding): Omit<Finding, "hint" | "phrase" | "matched" | "kinds"> => facts;

const identityOf = (found: Finding): string =>
  JSON.stringify({ ...factsOf(found), detail: found.matched ?? found.detail });

// One finding for each match, however many copies of a skill hold it. What the copies show of it
// differently stays, as kinds.
export const mergeCopies = (copies: Finding[][]): Finding[] =>
  [...Map.groupBy(copies.flat(), identityOf).values()].map((same) => {
    const [found] = same as [Finding];
    const shown = new Map(
      same.flatMap(shownAs).map((each) => [
        JSON.stringify([each.help, each.line, each.detail]),
        {
          severity: each.severity,
          confidence: each.confidence,
          help: each.help,
          hint: each.hint,
          detail: each.detail,
          ...(each.line !== undefined && { line: each.line }),
          ...(each.phrase && { phrase: each.phrase }),
        } satisfies Kind,
      ]),
    );
    return shown.size > 1 ? Object.assign({}, found, { kinds: [...shown.values()] }) : found;
  });

// What to show of the findings, by rule and explanation, in the order of their first one.
export const byExplanation = (findings: Finding[]): Finding[][] => [
  ...Map.groupBy(findings.flatMap(shownAs), ({ rule, help }) => `${rule}\0${help}`).values(),
];

const scan = (skill: ScannedSkill): Finding[] => {
  const { members, unread } = readArchives(skill.files);
  const unscanned = unread.map(({ file, detail }) =>
    finding("archive-contents", { severity: "warn", file, detail }),
  );
  const read = readSkill([...skill.files, ...members]);
  return [...defaultScanners.flatMap((scanner) => scanner(read)), ...unscanned].toSorted(
    (a, b) => rank(b.severity) - rank(a.severity),
  );
};

// Masks and cuts the detail of a finding just made. When that changes the detail, the phrase is no
// longer where it was, so it loses its mark.
export const finishDetail = <T extends Pick<Finding, "detail" | "phrase" | "matched" | "kinds">>(
  found: T,
): T => {
  for (const kind of found.kinds ?? []) finishDetail(kind);
  if (found.matched !== undefined) found.matched = capDetail(redact(found.matched));
  const detail = capDetail(redact(found.detail));
  if (detail !== found.detail) delete found.phrase;
  found.detail = detail;
  return found;
};

// A rule that keeps no match list has one match: its whole detail.
const matchesOf = ({ matches, severity, line, detail, confidence }: Finding): Match[] =>
  matches?.map((match) => ({ ...match, severity: gated(match.severity, confidence) })) ?? [
    { severity, line, text: detail },
  ];

export const scanMatches = (skill: ScannedSkill): (Finding & { matches: Match[] })[] =>
  scan(skill).map((found) => {
    const matches = matchesOf(found);
    return Object.assign(finishDetail(found), { matches });
  });

export const runScanners = (skill: ScannedSkill): Finding[] =>
  scan(skill).map(({ matches: _matches, ...found }) => finishDetail(found));
