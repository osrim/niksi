import type { SkillFile } from "../skill/files.ts";
import { scanMatches, shownDetail, type Finding, type Match, type ScannedSkill } from "./index.ts";
import { matchDetail } from "./redact.ts";
import { rank, strongest } from "./severity.ts";

export interface ComparedScan {
  // Info findings and every new warn or critical match, one finding each.
  findings: Finding[];
  // Warn and critical findings whose matches were all in the installed copy.
  unchanged: Finding[];
}

type Scanned = ReturnType<typeof scanMatches>[number];

// The strongest severity of each matched text, by rule and file. Lines are left out, so a match
// that only moved is not new. Matched texts are map keys, never joined, so a long text is not copied.
type Baseline = Map<string, Map<string, number>>;

const placeOf = ({ rule, file = "" }: Finding): string => `${rule}\0${file}`;

const baselineOf = (scanned: Scanned[]): Baseline => {
  const baseline: Baseline = new Map();
  for (const found of scanned) {
    const texts = baseline.get(placeOf(found)) ?? new Map<string, number>();
    baseline.set(placeOf(found), texts);
    for (const { text, severity } of found.matches) {
      texts.set(text, Math.max(texts.get(text) ?? -1, rank(severity)));
    }
  }
  return baseline;
};

// A match that got stronger than its installed copy counts as new.
const isUnchanged = (baseline: Baseline, found: Finding, match: Match): boolean =>
  (baseline.get(placeOf(found))?.get(match.text) ?? -1) >= rank(match.severity);

// Past the excerpt and its masking margin, so many matches in one long text each cost the same.
const QUOTE_REACH = 4096;

const quoted = ({ text, quiet = false, at = 0 }: Match, count: number): string => {
  const from = Math.max(0, at - QUOTE_REACH);
  return matchDetail(text.slice(from, at + QUOTE_REACH), quiet, count, at - from);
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
    const kept = stops.filter((match) => isUnchanged(baseline, found, match));
    const fresh = stops.filter((match) => !isUnchanged(baseline, found, match));
    for (const match of fresh) findings.push(fromMatches(found, [match]));
    if (kept.length > 0) unchanged.push(fromMatches(found, kept));
  }
  return { findings: findings.toSorted(bySeverity), unchanged: unchanged.toSorted(bySeverity) };
};
