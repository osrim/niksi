import { lineAt } from "../skill/text.ts";
import { judgeIndex, judgeStatement, type ProseJudge } from "./context.ts";
import type { Finding, Match, Severity } from "./index.ts";
import { matchDetail } from "./redact.ts";
import { strongest } from "./severity.ts";
import type { Statement } from "./shell.ts";

export interface LineMatch {
  severity: Severity;
  line: number;
  // Offset in the scanned text, for text order.
  index: number;
  // What the finding quotes.
  text: string;
  quiet: boolean;
}

export const statementMatch = (
  statement: Statement,
  judge: ProseJudge,
  severity: Severity,
  text = statement.text,
): LineMatch => {
  const { quiet, judged } = judgeStatement(statement, judge);
  return { severity: judged(severity), line: statement.line, index: statement.index, text, quiet };
};

export const patternMatch =
  (text: string, statements: readonly Statement[], judge: ProseJudge) =>
  (index: number, found: string, severity: Severity): LineMatch => {
    const { quiet, judged } = judgeIndex(statements, index, judge);
    return { severity: judged(severity), line: lineAt(text, index), index, text: found, quiet };
  };

// A line can match more than one pattern, so only its strongest match counts.
export const oncePerLine = <T extends LineMatch>(matches: readonly T[]): T[] => {
  const lines = Map.groupBy(
    matches.toSorted((a, b) => a.index - b.index),
    ({ line }) => line,
  );
  return [...lines.values()].flatMap((found) => strongest(found) ?? []);
};

const widest = (group: readonly LineMatch[]): LineMatch =>
  group.reduce((wide, next) => (next.text.length > wide.text.length ? next : wide));

// Matches that overlap in the text are one occurrence, as when a pattern and a command both read
// `rm -rf`. It gates as its strongest match and quotes the widest, so a command added to a matched
// one changes the quote.
export const occurrences = (found: readonly LineMatch[]): Match[] => {
  const groups: LineMatch[][] = [];
  let end = -1;
  for (const match of found.toSorted((a, b) => a.index - b.index)) {
    if (match.index < end) groups.at(-1)!.push(match);
    else groups.push([match]);
    end = Math.max(end, match.index + match.text.length);
  }
  return groups.map((group) => {
    const { severity, quiet } = strongest(group)!;
    const { line, text } = widest(group);
    return { severity, line, text, quiet };
  });
};

// The finding shows each line once, by its strongest match. Its match list keeps every occurrence.
export const strongestLine = (
  found: readonly LineMatch[],
): Pick<Finding, "severity" | "line" | "detail" | "matches"> | undefined => {
  const lines = oncePerLine(found);
  const best = strongest(lines);
  if (!best) return undefined;
  return {
    severity: best.severity,
    line: best.line,
    detail: matchDetail(best.text, best.quiet, lines.length),
    matches: occurrences(found),
  };
};
