import type { SkillFile } from "../skill/files.ts";
import { scanMatches, shownDetail, type Finding, type Match, type ScannedSkill } from "./index.ts";
import { DETAIL_LENGTH, excerpt, matchDetail } from "./redact.ts";
import { rank, strongest } from "./severity.ts";

export interface ComparedScan {
  // Info findings and every new warn or critical match, one finding each.
  findings: Finding[];
  // Warn and critical findings whose matches were all in the installed copy.
  unchanged: Finding[];
}

type Scanned = ReturnType<typeof scanMatches>[number];

// How many times each matched text and its evidence occur, by rule, file, and severity rank. Lines
// are left out, so a match that only moved is not new. Texts are map keys, never joined, so a long
// text is not copied.
type Baseline = Map<string, Map<string, Map<string, number[]>>>;

const placeOf = ({ rule, file = "" }: Finding): string => `${rule}\0${file}`;

const countsOf = (baseline: Baseline, found: Finding, match: Match): number[] | undefined =>
  baseline
    .get(placeOf(found))
    ?.get(match.text)
    ?.get(match.evidence ?? "");

const baselineOf = (scanned: Scanned[]): Baseline => {
  const baseline: Baseline = new Map();
  for (const found of scanned) {
    const texts = baseline.get(placeOf(found)) ?? new Map<string, Map<string, number[]>>();
    baseline.set(placeOf(found), texts);
    for (const match of found.matches) {
      const evidence = texts.get(match.text) ?? new Map<string, number[]>();
      texts.set(match.text, evidence);
      const counts = evidence.get(match.evidence ?? "") ?? [0, 0, 0];
      counts[rank(match.severity)]!++;
      evidence.set(match.evidence ?? "", counts);
    }
  }
  return baseline;
};

// Takes the weakest installed occurrence at least as strong as the match. A match that got
// stronger than its installed copy, or that occurs more often, is new.
const takeInstalled = (baseline: Baseline, found: Finding, match: Match): boolean => {
  const counts = countsOf(baseline, found, match);
  if (!counts) return false;
  for (let at = rank(match.severity); at < counts.length; at++) {
    if (counts[at]! > 0) {
      counts[at]!--;
      return true;
    }
  }
  return false;
};

// The strongest matches take installed occurrences first, so a weaker copy is the one left new.
const unchangedOf = (baseline: Baseline, found: Finding, stops: Match[]): Set<Match> =>
  new Set(
    stops
      .toSorted((a, b) => rank(b.severity) - rank(a.severity))
      .filter((match) => takeInstalled(baseline, found, match)),
  );

// Past the excerpt and its masking margin, so many matches in one long text each cost the same.
const QUOTE_REACH = 4096;

const quoted = (match: Match, count: number): string => {
  const { text, quiet = false, at = 0, evidence, evidenceLine } = match;
  const from = Math.max(0, at - QUOTE_REACH);
  const near = text.slice(from, at + QUOTE_REACH);
  if (evidence === undefined || evidenceLine === undefined) {
    return matchDetail(near, quiet, count, at - from);
  }
  const half = DETAIL_LENGTH / 2;
  return [
    `${excerpt(near, half, at - from)} → ${excerpt(evidence.slice(0, QUOTE_REACH), half)}`,
    `(line ${evidenceLine})`,
    ...(quiet ? ["(in a warning)"] : []),
    ...(count > 1 ? [`(${count} matches)`] : []),
  ].join(" ");
};

// Every match picked is the finding as the rule reported it, so a rule with no match list keeps its detail.
const fromMatches = (found: Scanned, picked: Match[]): Finding => {
  const { matches, line, ...rest } = found;
  if (picked.length === matches.length) return { ...rest, ...(line === undefined ? {} : { line }) };
  const best = strongest(picked)!;
  return {
    ...rest,
    severity: best.severity,
    ...(best.line === undefined ? {} : { line: best.line }),
    detail: shownDetail(
      best.detail === undefined
        ? quoted(best, picked.length)
        : [best.detail, ...(picked.length > 1 ? [`(${picked.length} matches)`] : [])].join(" "),
    ),
  };
};

const bySeverity = (a: Finding, b: Finding): number => rank(b.severity) - rank(a.severity);

// `installed` undefined means no baseline: every match is new.
export const newFindings = (
  installed: SkillFile[] | undefined,
  skill: ScannedSkill,
): ComparedScan => {
  const baseline = baselineOf(installed ? scanMatches({ ...skill, files: installed }) : []);
  const findings: Finding[] = [];
  const unchanged: Finding[] = [];
  for (const found of scanMatches(skill)) {
    if (found.severity === "info") {
      findings.push(fromMatches(found, found.matches));
      continue;
    }
    const stops = found.matches.filter((match) => match.severity !== "info");
    const held = unchangedOf(baseline, found, stops);
    const kept = stops.filter((match) => held.has(match));
    const fresh = stops.filter((match) => !held.has(match));
    for (const match of fresh) findings.push(fromMatches(found, [match]));
    if (kept.length > 0) unchanged.push(fromMatches(found, kept));
  }
  return { findings: findings.toSorted(bySeverity), unchanged: unchanged.toSorted(bySeverity) };
};
