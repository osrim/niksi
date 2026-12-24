import type { Detected } from "./index.ts";
import { patternMatch, statementMatch, strongestLine, type LineMatch } from "./line-match.ts";
import type { TextFile } from "./skill-text.ts";
import {
  everyMatch,
  greedyChain,
  lazyChain,
  perSegment,
  token,
  type Finder,
} from "./token-chain.ts";

const PATTERNS: Finder[] = [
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
  perSegment(
    lazyChain(
      token(/\b(?:powershell|pwsh)(?:\.exe)?\b/iu),
      token(/\s-(?:e|enc|encodedcommand)\s+["']?[a-z\d+/]{20,}/iu),
    ),
  ),
];

// Quoting such as n'c' hides a command from the raw text, so each command's unquoted words match too.
const commandMatches = (file: TextFile): LineMatch[] =>
  file.statements.flatMap((statement) =>
    statement.commands.flatMap((command) => {
      const words = command.words.join(" ");
      return PATTERNS.flatMap((find) =>
        find(words).map((found) => statementMatch(statement, file, "critical", found.text)),
      );
    }),
  );

export const reverseShell = (file: TextFile): Detected | undefined => {
  const at = patternMatch(file.text, file.statements, file);
  return strongestLine([
    ...PATTERNS.flatMap((find) =>
      find(file.text).map((found) => at(found.index, found.text, "critical")),
    ),
    ...commandMatches(file),
  ]);
};
