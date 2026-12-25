import { commandStarts } from "./command-start.ts";
import { commandName, leadsCommand } from "./interpreter.ts";
import type { JudgedRule, Sighting } from "./judged-finding.ts";
import { KINDS, type Explanation } from "./rule-list.ts";
import { lastAtOrBefore, type Command } from "./shell.ts";
import type { TextFile } from "./skill-text.ts";
import {
  everyMatch,
  greedyChain,
  lazyChain,
  perSegment,
  token,
  type Finder,
} from "./token-chain.ts";

const SHELLS: Finder[] = [
  everyMatch(/\b(?:ba|z|da)?sh\s+-i\s*>?&\s*\/dev\/(?:tcp|udp)\/[^\s]*/gu),
  everyMatch(/\/dev\/(?:tcp|udp)\/[\w.-]+\/\d{1,5}/gu),
  perSegment(
    greedyChain(token(/\b(?:nc|ncat|netcat)\b/u), token(/\s-[ec]\s+["']?\/bin\/(?:ba|z)?sh\b/u)),
    /[^\n|]+/gu,
  ),
  perSegment(greedyChain(token(/\bmkfifo\s+\S/u), token(/\|\s*(?:\/bin\/)?(?:ba)?sh\s+-i\b/u))),
  perSegment(greedyChain(token(/\bsocat\b/iu), token(/\b(?:exec|system):/iu))),
  perSegment(
    greedyChain(token(/\bpython[\d.]*\s+-c\s+/u), token(/\bsocket\b/u), token(/\bconnect\s*\(/u)),
  ),
  everyMatch(/\bpty\.spawn\(\s*["'](?:\/bin\/)?(?:ba|z)?sh["']\s*\)/gu),
  perSegment(greedyChain(token(/\bphp\s+-r\s+/u), token(/\bfsockopen\s*\(/u))),
  everyMatch(/\bruby\s+-rsocket\s+-e\b/gu),
];
const ENCODED_COMMAND = perSegment(
  lazyChain(
    token(/\b(?:powershell|pwsh)(?:\.exe)?\b/iu),
    token(/\s-(?:e|enc|encodedcommand)\s+["']?[a-z\d+/]{20,}/iu),
  ),
);

const { shell: SHELL, encoded: ENCODED } = KINDS["reverse-shell"];
const PATTERNS: [Finder, Explanation][] = [
  ...SHELLS.map((find): [Finder, Explanation] => [find, SHELL]),
  [ENCODED_COMMAND, ENCODED],
];

const findAll = (text: string) =>
  PATTERNS.flatMap(([find, explanation]) =>
    find(text).map((found) => Object.assign(found, { explanation })),
  );

const NETWORK_TOOL = /^(?:nc|ncat|netcat|socat|mkfifo|telnet)$/iu;

const isShellCommand = (word: string): boolean =>
  leadsCommand(word) || NETWORK_TOOL.test(commandName(word));

// The command's words as one text, and the way back from an offset in it to the scanned text.
const joinedWords = ({
  words,
  starts,
}: Command): { text: string; source: (index: number) => number } => {
  let length = 0;
  const froms = words.map((word) => {
    const from = length;
    length += word.length + 1;
    return from;
  });
  const source = (index: number): number => {
    const word = lastAtOrBefore(froms, index, (from) => from);
    return starts[word]! + index - froms[word]!;
  };
  return { text: words.join(" "), source };
};

const sightings = (file: TextFile): Sighting[] => {
  const startOf = commandStarts(file, isShellCommand);
  const inText = findAll(file.text).map(({ index, text, explanation }): Sighting => ({
    severity: "critical",
    explanation,
    index,
    command: startOf(index, index + text.length - 1) ?? index,
    quote: { text, at: 0 },
  }));
  // Quoting such as n'c' hides a command from the raw text, so each command's unquoted words match too.
  const inWords = file.statements.flatMap((statement) =>
    statement.commands.flatMap((command) => {
      const { text: words, source } = joinedWords(command);
      return findAll(words).map(({ index, text, explanation }): Sighting => ({
        severity: "critical",
        explanation,
        index: source(index),
        command: startOf(source(index), source(index + text.length - 1)),
        statement,
        quote: { text, at: 0 },
      }));
    }),
  );
  return [...inText, ...inWords];
};

export const reverseShell: JudgedRule = { sightings, comments: "lowered", counts: "lines" };
