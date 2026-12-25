import type { SkillFile } from "../skill/files.ts";
import { readArchives } from "./archive.ts";
import { capDetail, maskShown, redact, type Span } from "./redact.ts";
import { defaultScanners, finding } from "./rules.ts";
import { KINDS, type Explanation, type Rule } from "./rule-list.ts";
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

// What the scan knows of a file beside the detail of its finding, for a reader only.
export interface AboutFile {
  // The directory or archive that holds the file.
  directory: string;
  // The ending of an archive's name. A line that names no file has to say it.
  ending?: string;
  // The format of a program, by its content.
  program?: string;
  // The extension that the content does not match.
  notReal?: string;
  // What else tells it from another file of its type: its format, the executable bit.
  traits: string[];
}

// What one kind of match adds to a finding, for a reader only.
export interface Kind extends Explanation {
  severity: Severity;
  confidence?: Confidence;
  line?: number;
  detail: string;
  phrase?: Span;
  about?: AboutFile;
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
  // Each kind of match, when the rule found several. The finding itself is their strongest, and it
  // alone decides, counts, and is accepted.
  kinds?: Kind[];
  about?: AboutFile;
  accepted?: true;
  deniedBy?: "policy.denyWarn";
  raw?: never;
}

// A finding as a rule words it. It can hold a secret, so nothing that shows findings takes it.
// `finish` makes the finding to show.
export interface RawFinding extends Omit<Finding, "raw"> {
  raw: true;
  // What tells it from another finding, when that is not its detail.
  key?: () => string;
  // Every match of the rule in the file.
  matches?: Match[];
}

// What a rule reports for one file.
export type Detected = Pick<
  RawFinding,
  "severity" | "line" | "detail" | "key" | "phrase" | "kinds" | "matches"
>;

export interface ScannedSkill {
  name: string;
  files: SkillFile[];
}

export type Scanner = (skill: SkillText) => RawFinding[];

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
  kinds: _kinds,
  about: _about,
  ...facts
}: Finding): Omit<Finding, "hint" | "phrase" | "kinds" | "about"> => facts;

// Beside the findings and not in them, because a key can hold what a finding must not show.
const keys = new WeakMap<Finding, () => string>();

// The kind of a match words the help, so for a rule with kinds the help tells nothing apart.
const identityOf = (found: Finding): string => {
  const { help, detail, ...facts } = factsOf(found);
  return JSON.stringify([facts, found.rule in KINDS ? "" : help, keys.get(found)?.() ?? detail]);
};

// One finding for each match, however many copies of a skill hold it. What the copies show of it
// differently stays, as kinds.
export const mergeCopies = (copies: Finding[][]): Finding[] =>
  [...Map.groupBy(copies.flat(), identityOf).values()].map((same) => {
    const [found] = same as [Finding];
    const shown = new Map(
      same.flatMap(shownAs).map((each) => [
        JSON.stringify([each.help, each.line, each.detail, each.about]),
        {
          severity: each.severity,
          confidence: each.confidence,
          help: each.help,
          hint: each.hint,
          detail: each.detail,
          ...(each.line !== undefined && { line: each.line }),
          ...(each.phrase && { phrase: each.phrase }),
          ...(each.about && { about: each.about }),
        } satisfies Kind,
      ]),
    );
    return shown.size > 1 ? Object.assign({}, found, { kinds: [...shown.values()] }) : found;
  });

// What to show of the findings, by rule and explanation, in the order of their first one.
export const byExplanation = (findings: Finding[]): Finding[][] => [
  ...Map.groupBy(findings.flatMap(shownAs), ({ rule, help }) => `${rule}\0${help}`).values(),
];

const scan = (skill: ScannedSkill): RawFinding[] => {
  const { members, unread } = readArchives(skill.files);
  const unscanned = unread.map(({ file, detail }) =>
    finding("archive-contents", { severity: "warn", file, detail }),
  );
  const read = readSkill([...skill.files, ...members]);
  return [...defaultScanners.flatMap((scanner) => scanner(read)), ...unscanned].toSorted(
    (a, b) => rank(b.severity) - rank(a.severity),
  );
};

type Wording = Pick<Finding, "detail" | "phrase">;

// The one way for the text of a rule to reach a reader. When masking changes the detail, the phrase
// is no longer where it was, so it loses its mark.
const show = ({ detail, phrase }: Wording, mask: typeof maskShown): Wording => {
  const shown = capDetail(mask(detail));
  return { detail: shown, ...(phrase && shown === detail && { phrase }) };
};

export const finish = ({
  raw: _raw,
  matches: _matches,
  key,
  detail,
  phrase,
  kinds,
  ...facts
}: RawFinding): Finding => {
  // The list of links shows whole addresses.
  const mask = facts.rule === "external-url" ? redact : maskShown;
  const wording = (raw: Wording) => show(raw, mask);
  const found: Finding = {
    ...facts,
    ...wording({ detail, ...(phrase && { phrase }) }),
    ...(kinds && {
      kinds: kinds.map(({ detail: own, phrase: at, ...kind }) =>
        Object.assign(kind, wording({ detail: own, ...(at && { phrase: at }) })),
      ),
    }),
  };
  keys.set(found, () => capDetail(redact(key?.() ?? detail)));
  return found;
};

// A rule that keeps no match list has one match: its whole detail.
const matchesOf = ({ matches, severity, line, detail, key, confidence }: RawFinding): Match[] =>
  matches?.map((match) => ({ ...match, severity: gated(match.severity, confidence) })) ?? [
    { severity, line, text: key?.() ?? detail },
  ];

export const scanMatches = (skill: ScannedSkill): (Finding & { matches: Match[] })[] =>
  scan(skill).map((found) => Object.assign(finish(found), { matches: matchesOf(found) }));

export const runScanners = (skill: ScannedSkill): Finding[] => scan(skill).map(finish);
