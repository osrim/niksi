import { commandStarts } from "./command-start.ts";
import {
  commandName,
  EXEC_SINK,
  INTERPRETER,
  isCodeFlag,
  leadsCommand,
  RUNS_ARGUMENT,
  runsStdin,
} from "./interpreter.ts";
import type { JudgedRule, Sighting } from "./judged-finding.ts";
import type { Command, Statement } from "./shell.ts";
import type { TextFile } from "./skill-text.ts";
import {
  anyOf,
  everyMatch,
  lazyChain,
  perSegment,
  token,
  type Finder,
  type Token,
} from "./token-chain.ts";

const DECODER = String.raw`b64decode|base64_decode|base64\.decode(?:bytes|string)|atob\s*\(|base64[ \t]+(?:-d|-D|--decode)\b|codecs\.decode\s*\(|bytes\.fromhex\s*\(|zlib\.decompress\s*\(|marshal\.loads\s*\(|(?<![.\w])compile\s*\(|["']{2}\.join\(\s*(?:map\(\s*chr\b|\[\s*chr\s*\(|chr\s*\()|String\.fromCharCode\s*\(`;
const SINK = String.raw`${EXEC_SINK}|\bnew[ \t]+Function\s*\(|(?<![.\w])eval[ \t]+["'$\x60]|\|[ \t]*(?:ba|z|da)?sh\b`;

// Each chain gets its own tokens, which stay linear only when asked at rising offsets.
const decodesInline = (): Token => token(new RegExp(DECODER, "u"));
// Buffer.from decodes only with a "base64" argument, which may come after any other argument.
// A decoder inside its parentheses ends first, so it starts a chain of its own.
const decodesBuffer = (): Token => lazyChain(token(/Buffer\.from\(/u), token(/["']base64["']/u));
const runsCode = (): Token => token(new RegExp(SINK, "u"));

const CONCATENATED_GETATTR = lazyChain(token(/\bgetattr\s*\(/u), token(/["']\s*\+\s*["']/u));
const CALL = /[^\S\n]*\(/uy;

// getattr(obj, "sys" + "tem")(…): the name is joined inside the parentheses right before a call.
const calledGetattr: Finder = (text) =>
  Array.from(text.matchAll(/[^)\n]+/gu)).flatMap(({ 0: part, index }) => {
    const span = CONCATENATED_GETATTR(part, 0);
    const close = index + part.length;
    if (span === undefined || text[close] !== ")") return [];
    CALL.lastIndex = close + 1;
    if (!CALL.test(text)) return [];
    return [{ index: index + span.start, text: text.slice(index + span.start, CALL.lastIndex) }];
  });

const PATTERNS: Finder[] = [
  perSegment(
    anyOf(
      lazyChain(decodesInline(), runsCode()),
      lazyChain(decodesBuffer(), runsCode()),
      lazyChain(runsCode(), anyOf(decodesInline(), decodesBuffer())),
    ),
  ),
  calledGetattr,
  everyMatch(/\b__import__\s*\(\s*["']os["']\s*\)\s*\.\s*system\s*\(/gu),
];

const HEX_ESCAPE = /\\x[\da-f]{2}/iu;

// Each check asks only whether some argument matches, so a decoder that fails at one
// start also fails at every later start of the same name, which sees fewer arguments.
const DECODERS: Record<string, (args: string[]) => boolean> = {
  base64: (args) => args.some((arg) => /^(?:-[a-zA-Z]*[dD][a-zA-Z]*|--decode)$/u.test(arg)),
  xxd: (args) => args.some((arg) => /^-(?:[ps]*r[ps]*|revert)$/u.test(arg)),
  openssl: (args) => args.includes("-d"),
  printf: (args) => args.some((arg) => HEX_ESCAPE.test(arg)),
  echo: (args) =>
    args.some((arg) => /^-[a-zA-Z]*e/u.test(arg)) && args.some((arg) => HEX_ESCAPE.test(arg)),
  rev: () => true,
  gunzip: () => true,
};

const OPENSSL_DECODES = /^(?:enc|base64)$/u;

interface Decoder {
  name: string;
  check: (args: string[]) => boolean;
  argsFrom: number;
}

// openssl decodes only through its enc and base64 subcommands, so its name includes one.
const decoderAt = (words: string[], i: number): Decoder | undefined => {
  const command = commandName(words[i] ?? "");
  const check = Object.hasOwn(DECODERS, command) ? DECODERS[command] : undefined;
  if (check === undefined) return undefined;
  if (command !== "openssl") return { name: command, check, argsFrom: i + 1 };
  const subcommand = words[i + 1] ?? "";
  return OPENSSL_DECODES.test(subcommand)
    ? { name: `openssl ${subcommand}`, check, argsFrom: i + 2 }
    : undefined;
};

const decodesAt = (words: string[], decoder: Decoder | undefined): boolean =>
  decoder?.check(words.slice(decoder.argsFrom)) ?? false;

// Prose names the command after other words, as in "decode it with xxd -r | sh", and may name more
// than one. Each decoder reads the words up to the next. When none decodes alone, the first one that
// decodes with all the words after it counts. Trying each name from its first start only keeps a
// long line linear.
const decodersInProse = (words: string[]): number[] => {
  const named = words.flatMap((_, i) => {
    const decoder = decoderAt(words, i);
    return decoder ? [{ i, decoder }] : [];
  });
  const alone = named.filter(({ decoder }, n) =>
    decoder.check(words.slice(decoder.argsFrom, named[n + 1]?.i)),
  );
  if (alone.length > 0) return alone.map(({ i }) => i);
  const firsts = new Map(named.toReversed().map((each) => [each.decoder.name, each]));
  return [...firsts.values()].filter(({ decoder }) => decodesAt(words, decoder)).map(({ i }) => i);
};

// The words that name a decoder.
const decoders = (words: string[], prose: boolean): number[] => {
  if (prose) return decodersInProse(words);
  return decodesAt(words, decoderAt(words, 0)) ? [0] : [];
};

const decodesInside = (file: TextFile, body: string): boolean =>
  file
    .statementsIn(body)
    .some((statement) =>
      statement.commands.some((command) => decoders(command.words, false).length > 0),
    );

const runsSubstitution = (file: TextFile, { words, wrappers, substitutions }: Command): boolean => {
  const [first = "", ...args] = words;
  const name = commandName(first);
  const runsAny =
    /^["'`]?(?:\$\(|`)/u.test(first) || RUNS_ARGUMENT.test(name) || wrappers.includes("exec");
  const runs = (kind: string): boolean =>
    runsAny ||
    (INTERPRETER.test(name) && (kind === "<(" || args.some((arg) => isCodeFlag(name, arg))));
  return substitutions.some((sub) => runs(sub.kind) && decodesInside(file, sub.body));
};

// Where each decoder, or the command that runs what a substitution decodes, starts.
const decodings = (file: TextFile, { kind, commands }: Statement): number[] => {
  const prose = kind === "prose";
  const lastRun = commands.findLastIndex((command) => runsStdin(command.words, prose));
  return commands.flatMap((command, i) => {
    const piped = i < lastRun ? decoders(command.words, prose) : [];
    if (piped.length > 0) return piped.map((word) => command.starts[word]!);
    return runsSubstitution(file, command) ? [command.index] : [];
  });
};

const sightings = (file: TextFile): Sighting[] => {
  const startOf = commandStarts(file, leadsCommand);
  return [
    ...file.statements.flatMap((statement) =>
      decodings(file, statement).map((index): Sighting => ({
        severity: "critical",
        index,
        command: startOf(index),
        statement,
        quote: { text: statement.text, at: index - statement.index },
      })),
    ),
    ...PATTERNS.flatMap((find) => find(file.text)).map(({ index, text }): Sighting => ({
      severity: "critical",
      index,
      command: startOf(index, index + text.length - 1) ?? index,
      quote: { text, at: 0 },
    })),
  ];
};

export const base64Exec: JudgedRule = { sightings, comments: "lowered", counts: "lines" };
