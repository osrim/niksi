import type { Detected, RawFinding, Severity } from "./index.ts";
import { countMark, excerpt, worded, type Mask } from "./redact.ts";

const GAP_LINES = 20;
const PAD_WIDTH = 200;
const SNIPPET_LENGTH = 80;

const BLANK = /^[ \t\r]*$/u;
const RUN = /[ \t]+/gu;
const NOT_SPACE = /\S/u;
// Padding before a table border or a box-drawing character usually aligns columns.
const ALIGNED = /^[|\u{2500}-\u{257F}]/u;

interface Pad {
  line: number;
  what: string;
  // The text the padding pushes out of view.
  pushed: string;
  aligned: boolean;
  // Later runs on a line push text inside the first run's text, so only the first is scanned.
  scanned: boolean;
}

const lineStarts = (lines: string[]): number[] => {
  const starts = [0];
  for (const line of lines) starts.push(starts.at(-1)! + line.length + 1);
  return starts;
};

// A gap pushes the text after it, up to the next gap.
const gaps = (text: string, lines: string[]): Pad[] => {
  const starts = lineStarts(lines);
  const found: { line: number; blank: number }[] = [];
  let blank = 0;
  for (const [i, line] of lines.entries()) {
    if (BLANK.test(line)) {
      blank++;
      continue;
    }
    if (blank >= GAP_LINES) found.push({ line: i, blank });
    blank = 0;
  }
  return found.map(({ line, blank: count }, i) => ({
    line: line + 1,
    what: `${count} blank lines`,
    pushed: text.slice(starts[line], starts[found[i + 1]?.line ?? lines.length]),
    aligned: false,
    scanned: true,
  }));
};

const runs = (lines: string[]): Pad[] =>
  lines.flatMap((line, i) =>
    [...line.matchAll(RUN)]
      .filter(
        ({ 0: run, index }) =>
          run.length >= PAD_WIDTH && NOT_SPACE.test(line[index + run.length] ?? ""),
      )
      .map(({ 0: run, index }, nth) => {
        const pushed = line.slice(index + run.length);
        return {
          line: i + 1,
          what: `${run.length} spaces or tabs`,
          pushed,
          aligned: ALIGNED.test(pushed),
          scanned: nth === 0,
        };
      }),
  );

const criticalRules = (found: RawFinding[]): string[] => [
  ...new Set(found.flatMap((f) => (f.severity === "critical" ? [f.rule] : []))),
];

interface Judged {
  pad: Pad;
  rules: string[];
  severity: Severity;
}

const firstLine = (pad: Pad): string => pad.pushed.split("\n", 1)[0]!;

const shown = ({ pad, rules }: Judged, mask?: Mask): string =>
  [
    `${pad.what} before "${excerpt(firstLine(pad), SNIPPET_LENGTH, 0, mask)}"`,
    ...(rules.length > 0 ? [`(${rules.join(", ")})`] : []),
  ].join(" ");

// `scan` runs the text rules over the pushed text. The first pad whose text has a critical match
// wins. An aligned pad counts only with a critical match.
export const whitespacePadding = (
  text: string,
  scan: (pushed: string) => RawFinding[],
): Detected | undefined => {
  const lines = text.split("\n");
  const pads = [...gaps(text, lines), ...runs(lines)].toSorted((a, b) => a.line - b.line);
  const judged = pads.flatMap((pad): Judged[] => {
    const rules = pad.scanned ? criticalRules(scan(pad.pushed)) : [];
    if (rules.length === 0 && pad.aligned) return [];
    return [{ pad, rules, severity: rules.length > 0 ? "critical" : "warn" }];
  });
  const best = judged.find(({ rules }) => rules.length > 0) ?? judged[0];
  if (!best) return undefined;
  return {
    severity: best.severity,
    line: best.pad.line,
    ...worded((mask) => [shown(best, mask), ...countMark(judged.length)].join(" ")),
    matches: judged.map((each) => ({
      severity: each.severity,
      line: each.pad.line,
      text: firstLine(each.pad),
      evidence: [each.pad.what, ...each.rules].join(" "),
      detail: shown(each),
    })),
  };
};
