import { lineAt } from "../skill/text.ts";
import type { Confidence, Detected, Finding, Kind, Match, Quote, Severity } from "./index.ts";
import {
  countMark,
  DETAIL_LENGTH,
  excerpt,
  excerptPhrase,
  maskShown,
  redact,
  type Excerpt,
  type Mask,
} from "./redact.ts";
import type { Explanation } from "./rule-list.ts";
import { gated, lowerIf, rank, stronger, strongest } from "./severity.ts";
import { statementAt, type Statement } from "./shell.ts";
import type { TextFile } from "./skill-text.ts";

// Where a rule saw something. Offsets are in the scanned text.
export interface Place {
  // Where the match starts.
  index: number;
  // Where the command or phrase that a prohibition would govern starts. Undefined skips the
  // check: the rule ignores prohibitions, or the match spans several clauses.
  command: number | undefined;
  // The statement that holds the match, when the rule reads statements.
  statement?: Statement;
  quote: Quote;
  // The text that `update` compares, when it is not the quoted text.
  compared?: string;
}

export interface Sighting extends Place {
  // Before a prohibition, a comment, or demoted prose lowers it.
  severity: Severity;
  // When they differ from the rule's own.
  confidence?: Confidence;
  explanation?: Explanation;
  // The command that completes the match, such as the one that runs a download. The weaker judgement
  // of the two places counts.
  run?: Place;
}

export interface JudgedRule {
  sightings: (file: TextFile) => Sighting[];
  // Whether a match in a comment drops one level.
  comments: "lowered" | "kept";
  // "lines" counts a line once, however many patterns match on it, and merges the matches that
  // overlap into one.
  counts: "lines" | "matches";
}

interface Judged extends Sighting {
  line: number;
  quiet: boolean;
}

const lineOf = (file: TextFile, { statement, index }: Place): number =>
  statement?.line ?? lineAt(file.text, index);

// Only code holds comments, so prose after a code block that ends in one is not a comment.
const isComment = (file: TextFile, { statement, index }: Place): boolean => {
  if (statement) return statement.kind === "comment";
  if (!file.isCode(index)) return false;
  const nearest = statementAt(file.statements, index);
  return nearest?.kind === "comment" && index < nearest.index + nearest.text.length;
};

const judgePlace = (
  { comments }: JudgedRule,
  file: TextFile,
  place: Place,
  severity: Severity,
): Pick<Judged, "severity" | "quiet"> => {
  if (place.command !== undefined && file.afterProhibition(place.command)) {
    return { severity: "info", quiet: true };
  }
  const lowered = file.demoted(place.index) || (comments === "lowered" && isComment(file, place));
  return { severity: lowerIf(lowered, severity), quiet: false };
};

// In text order, so the first of the strongest matches is the first in the file.
const judge = (rule: JudgedRule, file: TextFile): Judged[] =>
  rule
    .sightings(file)
    .toSorted((a, b) => a.index - b.index)
    .map((sighting) => {
      const own = judgePlace(rule, file, sighting, sighting.severity);
      const run = sighting.run && judgePlace(rule, file, sighting.run, sighting.severity);
      const { severity, quiet } = run && stronger(own.severity, run.severity) ? run : own;
      return Object.assign(sighting, {
        severity: sighting.confidence ? gated(severity, sighting.confidence) : severity,
        quiet,
        line: lineOf(file, sighting),
      });
    });

const comparedText = ({ compared, quote }: Place): string => compared ?? quote.text;

const matchOf = (file: TextFile, judged: Judged): Match => {
  const { severity, line, quiet, quote, run, confidence, explanation } = judged;
  return {
    severity,
    line,
    text: comparedText(judged),
    quiet,
    quote,
    ...(confidence && { confidence }),
    ...(explanation && { explanation }),
    ...(run && { evidence: comparedText(run), run: { line: lineOf(file, run), quote: run.quote } }),
  };
};

const quoteStart = ({ index, quote }: Judged): number => index - quote.at;

const quoteEnd = (judged: Judged): number => quoteStart(judged) + judged.quote.text.length;

const widest = (group: readonly Judged[]): Judged =>
  group.reduce((wide, next) => (next.quote.text.length > wide.quote.text.length ? next : wide));

// Gates as the strongest match of the group and quotes the widest, so a command added to a matched
// one changes the quote. The quote still shows the strongest.
const merged = (group: readonly Judged[]): Judged => {
  const best = strongest(group)!;
  const wide = widest(group);
  const { text } = wide.quote;
  const at = Math.min(Math.max(best.index - quoteStart(wide), 0), text.length);
  return {
    ...wide,
    severity: best.severity,
    quiet: best.quiet,
    quote: { text, at },
    ...(best.explanation && { explanation: best.explanation }),
  };
};

// Matches that overlap in the text are one occurrence, as when a pattern and a command both read
// `rm -rf`.
const occurrences = (found: readonly Judged[]): Judged[] => {
  const groups: Judged[][] = [];
  let end = -1;
  for (const match of found.toSorted((a, b) => quoteStart(a) - quoteStart(b))) {
    if (quoteStart(match) < end) groups.at(-1)!.push(match);
    else groups.push([match]);
    end = Math.max(end, quoteEnd(match));
  }
  return groups.map(merged);
};

// Past the excerpt and its masking margin, so many matches in one long text each cost the same.
const QUOTE_REACH = 8192;

// A phrase shows few words after it, so less of the text there can matter.
const PHRASE_REACH = 2048;

const nearby = ({ text, at }: Quote, after: number): { text: string; at: number } => {
  const from = Math.max(0, at - QUOTE_REACH);
  return { text: text.slice(from, at + after), at: at - from };
};

const quoted = (quote: Quote, room: number, mask: Mask): string => {
  if (quote.verbatim && quote.text.length <= room) return mask(quote.text);
  const { text, at } = nearby(quote, QUOTE_REACH);
  return excerpt(text, room, at, mask);
};

// Each command of a pair gets half the room, plus what the other leaves unused.
const roomBeside = ({ text }: Quote): number =>
  DETAIL_LENGTH - Math.min(text.length, DETAIL_LENGTH / 2);

const wordsOf = ({ detail, text, quote = { text, at: 0 }, run }: Match, mask: Mask): string => {
  if (detail !== undefined) return detail;
  if (!run) return quoted(quote, DETAIL_LENGTH, mask);
  return `${quoted(quote, roomBeside(run.quote), mask)} → ${quoted(run.quote, roomBeside(quote), mask)} (line ${run.line})`;
};

const shown = (match: Match): Excerpt => {
  const { quote } = match;
  if (quote?.length === undefined) return { text: wordsOf(match, maskShown) };
  const around = nearby(quote, quote.length + PHRASE_REACH);
  return excerptPhrase(around.text, around.at, quote.length);
};

// How a finding words a match, out of `count` matches.
const describe = (match: Match, count: number): Pick<Detected, "detail" | "phrase" | "key"> => {
  const { text, phrase } = shown(match);
  const marks = [...(match.quiet ? ["(in a warning)"] : []), ...countMark(count)];
  const { phrase: matched } = match.quote ?? {};
  // The words around a phrase tell nothing apart.
  const own = matched === undefined ? match : { ...match, quote: { text: matched, at: 0 } };
  return {
    detail: [text, ...marks].join(" "),
    ...(phrase && { phrase }),
    key: () => [wordsOf(own, redact), ...marks].join(" "),
  };
};

type Summary = Omit<Detected, "matches"> & Partial<Pick<Finding, "confidence" | keyof Explanation>>;

const linesIn = (matches: readonly Match[]): number =>
  new Set(matches.map(({ line }) => line)).size;

const summaryOf = (matches: readonly Match[], count: number): Summary => {
  const best = strongest(matches)!;
  const { severity, line, confidence, explanation } = best;
  return {
    severity,
    ...(confidence && { confidence }),
    ...(line !== undefined && { line }),
    ...describe(best, count),
    ...explanation,
  };
};

const kindOf = (matches: readonly Match[], count: number, explanation: Explanation): Kind => {
  const { key: _key, kinds: _kinds, ...kind } = summaryOf(matches, count);
  return { ...kind, ...explanation };
};

// The finding that `matches` give together: their strongest, and each kind when there are several.
export const summarize = (
  matches: readonly Match[],
  counts: JudgedRule["counts"] = "matches",
): Summary => {
  const countOf = (own: readonly Match[]): number =>
    counts === "lines" ? linesIn(own) : own.length;
  const kinds = [...Map.groupBy(matches, ({ explanation }) => explanation).entries()].flatMap(
    ([explanation, own]) => (explanation ? [kindOf(own, countOf(own), explanation)] : []),
  );
  return {
    ...summaryOf(matches, countOf(matches)),
    ...(kinds.length > 1 && {
      kinds: kinds.toSorted((a, b) => rank(b.severity) - rank(a.severity)),
    }),
  };
};

// The judged severity on each line the rule matched, for the rules that a match nearby raises.
export const judgedLines = (
  rule: JudgedRule,
  file: TextFile,
): { severity: Severity; line: number }[] =>
  judge(rule, file).flatMap(({ severity, line, run }) => {
    const own = { severity, line };
    return run ? [own, { severity, line: lineOf(file, run) }] : [own];
  });

export const judgedFinding = (
  rule: JudgedRule,
  file: TextFile,
): (Summary & Pick<Detected, "matches">) | undefined => {
  const judged = judge(rule, file);
  if (judged.length === 0) return undefined;
  const matches = judged.map((match) => matchOf(file, match));
  if (rule.counts === "matches") return { ...summarize(matches), matches };
  return {
    ...summarize(matches, "lines"),
    matches: occurrences(judged).map((match) => matchOf(file, match)),
  };
};
