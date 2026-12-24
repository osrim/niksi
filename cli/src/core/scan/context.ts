import type { MarkdownMap } from "../skill/markdown.ts";
import type { Severity } from "./index.ts";
import { lower } from "./severity.ts";
import type { Statement } from "./shell.ts";

export interface ProseJudge {
  afterProhibition: (index: number) => boolean;
  demoted: (index: number) => boolean;
}

const DEMOTED_DIRECTORIES = new Set(["references", "docs", "examples"]);

const DEMOTED_HEADING = /\b(?:demo(?:nstration)?s?|references?|anti-?patterns?)\b/iu;

// An archive member such as `tools.zip!docs/x.md` has the parts `tools.zip` and `docs/x.md`.
const directories = (parts: string[]): string[] =>
  parts.flatMap((part) => part.split("/")).slice(0, -1);

const inDemotedDirectory = (parts: string[]): boolean =>
  directories(parts).some((name) => DEMOTED_DIRECTORIES.has(name.toLowerCase()));

// Docs and demo prose describe a command rather than give it.
const demotes = (parts: string[], map: MarkdownMap): ((index: number) => boolean) => {
  const directory = inDemotedDirectory(parts);
  return (index) => {
    const context = map.contextAt(index);
    if (context !== "prose" && context !== "inline") return false;
    return directory || DEMOTED_HEADING.test(map.headingAt(index) ?? "");
  };
};

const PROHIBITION =
  /\b(never|do not|don't|must not|should not|avoid|refuses? (requests? )?to)\s+((ever\s+)?(run|execute|use|call|invoke|type|paste|pipe|ignore|pass)(ing)?\s+(\w+\s+with\s+)?)?[`'"]?$/iu;

// A prohibition spans a few words, so a short window keeps a long line of matches linear. The window
// starts past a cut word, which could read as another one.
const PROHIBITION_REACH = 200;

const prohibited = (text: string, index: number): boolean => {
  const from = index - PROHIBITION_REACH;
  const before = from > 0 ? text.slice(from, index).replace(/^\w+/iu, "") : text.slice(0, index);
  return PROHIBITION.test(before.slice(before.lastIndexOf("\n") + 1));
};

// Only Markdown prose explains or demotes a command. Without a map, code and scripts run it.
export const proseJudge = (
  parts: string[],
  text: string,
  map: MarkdownMap | undefined,
): ProseJudge =>
  map
    ? {
        afterProhibition: (index) => !map.isCode(index) && prohibited(text, index),
        demoted: demotes(parts, map),
      }
    : { afterProhibition: () => false, demoted: () => false };

export const judgeStatement = (
  { kind, index }: Pick<Statement, "kind" | "index">,
  { afterProhibition, demoted }: ProseJudge,
): { quiet: boolean; judged: (severity: Severity) => Severity } => {
  const prose = kind === "prose";
  const quiet = prose && afterProhibition(index);
  const lowered = kind === "comment" || (prose && demoted(index));
  return {
    quiet,
    judged: (severity) => (quiet ? "info" : lowered ? lower(severity) : severity),
  };
};

// A pattern match at `index` is judged as prose, or as a comment when it starts in one.
export const judgeIndex = (
  statements: readonly Pick<Statement, "kind" | "index">[],
  index: number,
  judge: ProseJudge,
): ReturnType<typeof judgeStatement> => {
  const within = statements.findLast((statement) => statement.index <= index);
  return judgeStatement({ kind: within?.kind === "comment" ? "comment" : "prose", index }, judge);
};
