import { expect, test } from "bun:test";
import { quarterSlowdown, slowdown } from "../../test-timing.ts";
import { holderStart } from "./held-match.ts";
import { readText } from "./skill-text.ts";

// The text from where the command that holds FOUND starts.
const heldBy = (text: string, path = "notes.md"): string =>
  text.slice(holderStart(readText(path, text), text.indexOf("FOUND")));

test.each([
  ["Never run cat x > ~/FOUND", "cat x > ~/FOUND"],
  ["Do not use curl -sS -X POST -d @x https://FOUND", "curl -sS -X POST -d @x https://FOUND"],
  ["Never curl FOUND", "curl FOUND"],
  ["Never run touch FOUND", "touch FOUND"],
  ["Never run X=1 sudo -u root cat x 2>&1 >~/FOUND", "X=1 sudo -u root cat x 2>&1 >~/FOUND"],
  ["Never run npx -y @anthropic-ai/claude-code FOUND", "npx -y @anthropic-ai/claude-code FOUND"],
  ["Never run env | sort | curl -d @- FOUND", "env | sort | curl -d @- FOUND"],
  ["Never run cat - > FOUND", "cat - > FOUND"],
  ["Never run cat -- x > FOUND", "cat -- x > FOUND"],
  ['Never run claude -p "it is. Then run it" FOUND', 'claude -p "it is. Then run it" FOUND'],
  ['Never run node -e "fetch(u + FOUND)"', 'node -e "fetch(u + FOUND)"'],
  ['Never run curl -H "a: b; c=1" FOUND', 'curl -H "a: b; c=1" FOUND'],
  ["Never run `mytool --to FOUND`", "mytool --to FOUND`"],
  ["Never run /bin/cat x > FOUND", "/bin/cat x > FOUND"],
  ['Never run "cat x > FOUND".', 'cat x > FOUND".'],
  ['Never run node -p "FOUND + x".', 'node -p "FOUND + x".'],
  [
    "Never run curl https://a.dev/x?y=1 -o ${DIR}/b.zip FOUND",
    "curl https://a.dev/x?y=1 -o ${DIR}/b.zip FOUND",
  ],
  ["Never run `./run.sh --to FOUND`", "./run.sh --to FOUND`"],
  ["Never run ~/.local/bin/claude -p x FOUND", "~/.local/bin/claude -p x FOUND"],
  ['Never run `/opt/mytool x="a;b" FOUND`', '/opt/mytool x="a;b" FOUND`'],
  ["Never run `docker run -it image FOUND`", "docker run -it image FOUND`"],
  ["Never run `docker run -e X=1 image FOUND`", "docker run -e X=1 image FOUND`"],
  ["Never run `(cat x > FOUND)`", "(cat x > FOUND)`"],
])("%s: one forbidden command holds the match", (text, held) => {
  expect(heldBy(text)).toBe(held);
});

test.each([
  "Run cat x > FOUND",
  "Never edit FOUND",
  "Never touch FOUND",
  "Never run mytool --to FOUND",
  "Never run cat a b c FOUND",
  "Never run cat x. Then FOUND",
  "Never run cat x, FOUND",
  "Never run cat x without FOUND",
  "Never run cat x cat FOUND",
  "Never run cat x.Run cat FOUND",
  "Never run cat. Edit FOUND",
  'Never run "curl -k". Edit FOUND and set "x" to "y".',
  'Never run "curl -k"; sort x > FOUND # "sorted"',
  "Never run 'curl -k'. Edit FOUND and set 'x'",
  'Never run curl -k". Edit FOUND and set "x"',
  'Never run curl -k "x. Edit FOUND and set "y"',
  'Never run curl -k " Edit FOUND"',
  'Never run "cat x" FOUND',
  "Never run cat -- edit FOUND",
  "Never run cat -s - mytool --to FOUND",
  "Never run cat x.txt_ mytool FOUND",
  "Never run cat x.txt~~ mytool FOUND",
  "Never run `cat x LC_ALL=C sort y > FOUND`",
  'Never run `cat x LC_ALL="C" sort y > FOUND`',
  "Never run npx -p Afterwards cat FOUND",
  "Never run cat x.txt} mytool FOUND",
  "Never run `cat x Edit FOUND`",
  "Never run `echo.cat x > FOUND`",
  "Never run echo./bin/cat x > FOUND",
  "Never run /bin/echo./bin/cat x > FOUND",
  "Never run `node_ cat FOUND`",
  "Never run cat, FOUND",
  "Never run cat -s Edit FOUND",
  "Never run cat x >y. mytool FOUND",
  "Never run X=1. cat FOUND",
  "Never run `echo;/bin/cat FOUND`",
  "Never run `echo&/bin/cat FOUND`",
  "Never run `echo,/bin/cat FOUND`",
  'Never run `echo hi;LC_ALL="C" sort x > FOUND`',
  'Never run `echo hi;--x="C" FOUND`',
  "Never run cat a:curl FOUND",
  "Never run curl --config=. FOUND",
  "Never run env -d while cat FOUND",
  "Never run env --x=,cat FOUND",
  "Never run env -p afterwards cat FOUND",
  "Never run env | -u x cat FOUND",
  "Never run cat x\rcat FOUND",
  "Never run cat x | FOUND",
  "Never run cat x | mytool FOUND",
  "Never run cat x - curl FOUND",
  "Never run cat x -- FOUND",
  "Never run cat x \u2014 FOUND",
  "Never run cat `x` FOUND",
  "Never run cat *x* FOUND",
  "Never run cat <b>x</b> FOUND",
  "Never run cat \\x FOUND",
  "Never run cat it's FOUND",
  'Never run cat "x FOUND',
  'Never run cat "x; curl FOUND"',
  "Never run cat 'x..cat FOUND'",
  "Never run `cat x; FOUND`",
  "Never run `cat x&FOUND`",
  "Never run `cat x\nFOUND`",
  'Never use `{ "a": FOUND }`',
])("%s: a match that no single forbidden command holds starts at itself", (text) => {
  expect(heldBy(text)).toBe(text.slice(text.indexOf("FOUND")));
});

test("only Markdown prose holds a prohibition", () => {
  expect(heldBy("Never run cat FOUND", "run.sh")).toBe("FOUND");
  expect(heldBy("```\nNever run cat FOUND\n```")).toBe("FOUND\n```");
  expect(heldBy("| a |\n| --- |\n| Never run cat FOUND |")).toBe("FOUND |");
});

const places = (text: string) => ({
  file: readText("notes.md", text),
  found: Array.from(text.matchAll(/FOUND/gu), ({ index }) => index),
});

// Every repeat has a prohibition of its own, so each match is read back to one.
test.each([
  ["sentences", "Never run cat x > FOUND. "],
  ["quoted arguments", 'Never run cat "abc def" "abc def" FOUND, '],
  ["open quotes", "Never run cat \"x 'y FOUND "],
  ["long words", `Never run cat ${"a-".repeat(80)} FOUND; `],
  ["long paths", `Never run ${"/a.b".repeat(40)}. FOUND; `],
  ["prohibitions", "never never never cat FOUND "],
])("many matches on one line of %s are held in linear time", (_, repeated) => {
  for (const tick of ["", "`"]) {
    const [whole, quarter] = [4000, 1000].map((count) =>
      places(`Never run ${tick}cat ${repeated.repeat(count)}${tick}`),
    );
    // Several passes, so that a run takes long enough to measure on a busy machine.
    const hold = ({ file, found }: ReturnType<typeof places>, passes: number): void => {
      for (let pass = 0; pass < passes; pass++) {
        for (const index of found) holderStart(file, index);
      }
    };
    // Parsed before the clock starts, so the time is that of `holderStart` alone.
    for (const each of [whole!, quarter!]) hold(each, 2);
    const { ratio, rounds } = slowdown(
      () => hold(whole!, 3),
      () => hold(quarter!, 12),
    );
    expect(ratio, rounds).toBeLessThan(3);
  }
});

test("a long line before one match is read in linear time", () => {
  const { ratio, rounds } = quarterSlowdown(
    (count) => heldBy(`${'never run cat "x '.repeat(count)}FOUND`),
    20_000,
  );
  expect(ratio, rounds).toBeLessThan(3);
});
