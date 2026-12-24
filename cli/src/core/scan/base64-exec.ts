import type { Detected } from "./index.ts";
import {
  commandName,
  EXEC_SINK,
  INTERPRETER,
  isCodeFlag,
  RUNS_ARGUMENT,
  runsStdin,
} from "./interpreter.ts";
import { patternMatch, statementMatch, strongestLine, type LineMatch } from "./line-match.ts";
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

// Prose names the command after other words, as in "decode it with xxd -r | sh".
// Trying each decoder name from its first start only keeps a long line linear.
const decodesInProse = (words: string[]): boolean => {
  const tried = new Set<string>();
  return words.some((_, i) => {
    const decoder = decoderAt(words, i);
    if (decoder === undefined || tried.has(decoder.name)) return false;
    tried.add(decoder.name);
    return decodesAt(words, decoder);
  });
};

const decodes = (words: string[], prose: boolean): boolean =>
  prose ? decodesInProse(words) : decodesAt(words, decoderAt(words, 0));

const decodesInside = (file: TextFile, body: string): boolean =>
  file
    .statementsIn(body)
    .some((statement) => statement.commands.some((command) => decodes(command.words, false)));

const runsSubstitution = (file: TextFile, { words, substitutions }: Command): boolean => {
  const [first = "", ...args] = words;
  const name = commandName(first);
  const runs = (kind: string): boolean =>
    /^["'`]?(?:\$\(|`)/u.test(first) ||
    RUNS_ARGUMENT.test(name) ||
    (INTERPRETER.test(name) && (kind === "<(" || args.some((arg) => isCodeFlag(name, arg))));
  return substitutions.some((sub) => runs(sub.kind) && decodesInside(file, sub.body));
};

const decodesAndRuns = (file: TextFile, statement: Statement): boolean => {
  const prose = statement.kind === "prose";
  const { commands } = statement;
  const decoder = commands.findIndex((command) => decodes(command.words, prose));
  if (decoder !== -1 && commands.slice(decoder + 1).some((c) => runsStdin(c.words, prose))) {
    return true;
  }
  return commands.some((command) => runsSubstitution(file, command));
};

const statementMatches = (file: TextFile): LineMatch[] =>
  file.statements
    .filter((statement) => decodesAndRuns(file, statement))
    .map((statement) => statementMatch(statement, file, "critical"));

const patternMatches = (file: TextFile): LineMatch[] => {
  const at = patternMatch(file.text, file.statements, file);
  return PATTERNS.flatMap((find) =>
    find(file.text).map((found) => at(found.index, found.text, "critical")),
  );
};

export const base64ExecMatches = (file: TextFile): LineMatch[] => [
  ...statementMatches(file),
  ...patternMatches(file),
];

export const base64Exec = (file: TextFile): Detected | undefined =>
  strongestLine(base64ExecMatches(file));
