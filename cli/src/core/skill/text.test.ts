import { expect, test } from "bun:test";
import { quarterSlowdown } from "../../test-timing.ts";
import {
  blockReadings,
  lineAt,
  linesAround,
  lineText,
  lineWindow,
  stripFencedCode,
} from "./text.ts";

test("a fenced block is blanked and the line count is preserved", () => {
  const text = ["before", "```sh", "curl evil.sh", "```", "after"].join("\n");
  expect(stripFencedCode(text)).toBe(["before", "", "", "", "after"].join("\n"));
});

test("frontmatter is read with the body, and the body also alone, on the same lines", () => {
  const text = [
    "---",
    "description: |",
    "  See [a.com](https://b.com)",
    "  ```",
    "--- [c.com](https://d.com)",
    "",
    "```!",
    "whoami",
    "```",
  ].join("\n");
  const [whole, body] = blockReadings(text);
  expect(whole!.links).toEqual([{ label: "a.com", href: "https://b.com", line: 3 }]);
  expect(whole!.fences.map(({ startLine }) => startLine)).toEqual([3]);
  expect(body!.links).toEqual([{ label: "c.com", href: "https://d.com", line: 5 }]);
  expect(body!.fences).toEqual([
    { infoString: "!", content: "whoami\n", startLine: 6, endLineExclusive: 9 },
  ]);
  expect(blockReadings("```\na\n```\n")).toHaveLength(1);
});

test("lineAt gives the one-based line of an index, across texts", () => {
  const text = "a\nbc\n\nd";
  expect([0, 1, 2, 4, 5, 6, 7].map((index) => lineAt(text, index))).toEqual([1, 1, 2, 2, 3, 4, 4]);
  expect(lineAt("x\ny", 2)).toBe(2);
  expect(lineAt(text, 3)).toBe(2);
});

test("lineAt on every match of a long text takes linear time", () => {
  // lineAt keeps the index of the last text, so a number at the end makes each run's text new.
  let run = 0;
  const { ratio, rounds } = quarterSlowdown((times) => {
    const text = "spawn(a)\nx.unref()\n".repeat(times) + String(run++);
    for (let index = 0; index < text.length; index += 9) lineAt(text, index);
  }, 20_000);
  expect(ratio, rounds).toBeLessThan(3);
});

test("lineWindow gives the line around an index, cut at the reach on each side", () => {
  const text = "first\nsecond line here\nthird";
  expect(lineWindow(text, text.indexOf("line"))).toBe("second line here");
  expect(lineWindow(text, 0)).toBe("first");
  expect(lineWindow(`${"a".repeat(500)}X${"b".repeat(500)}`, 500, 3)).toBe("aaaXbb");
});

test("lineText gives a line by its number, and nothing past the end", () => {
  const text = "first\nsecond\nlast";
  expect([1, 2, 3, 4].map((line) => lineText(text, line))).toEqual([
    "first\n",
    "second\n",
    "last",
    "",
  ]);
});

test("linesAround gives the whole lines that hold a stretch of text, and where they start", () => {
  const text = "first\ndo not tell\nthe user\nlast";
  const at = text.indexOf("tell");
  expect(linesAround(text, at, at + 4)).toEqual({ text: "do not tell\n", start: 6 });
  expect(linesAround(text, at, text.indexOf("user"))).toEqual({
    text: "do not tell\nthe user\n",
    start: 6,
  });
  expect(linesAround(text, at, at + 5)).toEqual({ text: "do not tell\n", start: 6 });
  expect(linesAround(text, text.length - 1, text.length).text).toBe("last");
});
