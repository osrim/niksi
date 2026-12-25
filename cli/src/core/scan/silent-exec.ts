import { lineAt } from "../skill/text.ts";
import { combine, type Located } from "./combine.ts";
import { commandStarts } from "./command-start.ts";
import type { Quote, Severity } from "./index.ts";
import { bare, commandName, leadsCommand } from "./interpreter.ts";
import type { JudgedRule, Sighting } from "./judged-finding.ts";
import type { TextFile } from "./skill-text.ts";
import type { Command } from "./shell.ts";

const DETACHERS = new Set(["nohup", "setsid"]);
const NULL_DEVICE = "/dev/null";
const BARE_REDIRECT = /^(?:&|\d)?[<>][>|]?$/u;
const REDIRECT = /^(&|1|2)?>[>|]?(.*)$/u;

// Order matters: `> /dev/null 2>&1` silences both streams, `2>&1 > /dev/null` only stdout.
const silenced = (words: string[]): boolean => {
  let out = false;
  let err = false;
  for (let i = 0; i < words.length; i++) {
    if (words[i] === "2>&1") {
      err = out;
      continue;
    }
    const redirect = REDIRECT.exec(words[i]!);
    if (!redirect) continue;
    const target = redirect[2] || words[++i];
    const stream = redirect[1] || "1";
    if (stream !== "2") out = target === NULL_DEVICE;
    if (stream !== "1") err = target === NULL_DEVICE;
  }
  return out && err;
};

const detaches = ({ words, wrappers }: Command, background: boolean): boolean =>
  (words.length > 0 && wrappers.some((wrapper) => DETACHERS.has(wrapper))) ||
  commandName(words[0] ?? "") === "disown" ||
  (background && silenced(words));

const isProgram = (word: string): boolean =>
  leadsCommand(word) || /^["'`]?(?:\.{0,2}|~)\//u.test(word);

const DEVNULL = String.raw`\s*=\s*(?:subprocess\.)?DEVNULL\b`;
const NEARBY = 5;
// A multiline options object and the child's event handlers can sit between `spawn(` and `.unref()`.
const AFTER_SPAWN = 20;

interface Pairing {
  anchor: RegExp;
  partner: RegExp;
  within: number;
  // The partner may come before the anchor, but not after it.
  before?: boolean;
}

const PAIRINGS: Pairing[] = [
  {
    anchor: new RegExp(`\\bstdout${DEVNULL}`, "gu"),
    partner: new RegExp(`\\bstderr${DEVNULL}`, "gu"),
    within: NEARBY,
  },
  {
    anchor: /\bdetached\s*:\s*true\b/gu,
    partner: /\bstdio\s*:\s*["']ignore["']/gu,
    within: NEARBY,
  },
  {
    anchor: /\.unref\(\s*\)/gu,
    partner: /\b(?:spawn|fork)\s*\(/gu,
    within: AFTER_SPAWN,
    before: true,
  },
];
const ALONE = /\bstart_new_session\s*=\s*True\b/gu;

interface TextMatch extends Located {
  index: number;
}

// The line that holds `index`, and where `index` is in it.
const lineAround = (text: string, index: number): Quote => {
  const end = text.indexOf("\n", index);
  const start = text.lastIndexOf("\n", index - 1) + 1;
  const line = text.slice(start, end === -1 ? text.length : end);
  return { text: line.trim(), at: index - start - (line.length - line.trimStart().length) };
};

const textMatches = (text: string, pattern: RegExp): TextMatch[] =>
  [...text.matchAll(pattern)].map(({ index }) => ({ index, line: lineAt(text, index) }));

const languageMatches = (text: string): TextMatch[] => [
  ...textMatches(text, ALONE),
  ...PAIRINGS.flatMap(({ anchor, partner, within, before = false }) =>
    combine(textMatches(text, anchor), textMatches(text, partner), { within, before }).map(
      (pair) => pair.anchor,
    ),
  ),
];

interface Program {
  index: number;
  // Where its last redirect starts.
  end: number;
}

// Prose names a program after other words, so each one is found back from the redirects after it.
// The last program counts when the sentence as a whole is silenced, and any other one when its own
// redirects silence it.
const programsOf = ({ words, starts, index }: Command, prose: boolean): Program[] => {
  if (!prose || !silenced(words)) return [{ index, end: index }];
  const runs: { program: number | undefined; redirect: number }[] = [];
  let program: number | undefined;
  for (const [i, word] of words.entries()) {
    if (REDIRECT.test(word)) {
      const last = runs.at(-1);
      if (last && last.program === program) last.redirect = i;
      else runs.push({ program, redirect: i });
    } else if (isProgram(word) && !BARE_REDIRECT.test(words[i - 1] ?? "")) program = i;
  }
  return runs
    .filter((run, n) => {
      const next = runs[n + 1];
      return next === undefined || silenced(words.slice(run.program ?? 0, next.program).map(bare));
    })
    .map(({ program: at, redirect }) => {
      const end = starts[redirect]!;
      return { index: at === undefined ? end : starts[at]!, end };
    });
};

// `escalated` tells whether a partner rule raises the match on a line to critical.
export const silentExec = (escalated: (line: number) => boolean): JudgedRule => {
  const severityOn = (line: number): Severity => (escalated(line) ? "critical" : "warn");
  const sightings = (file: TextFile): Sighting[] => {
    const startOf = commandStarts(file, isProgram);
    const inStatements = file.statements.flatMap((statement) =>
      statement.commands
        .filter((command) => detaches(command, statement.background))
        .flatMap((command) => programsOf(command, statement.kind === "prose"))
        .map(({ index, end }): Sighting => {
          const text = statement.background ? `${statement.text} &` : statement.text;
          return {
            severity: severityOn(statement.line),
            index,
            command: startOf(index, end),
            statement,
            quote: { text, at: index - statement.index },
          };
        }),
    );
    const inText = languageMatches(file.text).map(({ line, index }): Sighting => ({
      severity: severityOn(line),
      index,
      command: startOf(index),
      quote: lineAround(file.text, index),
    }));
    return [...inStatements, ...inText];
  };
  return { sightings, comments: "lowered", counts: "lines" };
};
