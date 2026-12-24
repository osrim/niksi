import { expect, test } from "bun:test";
import { Writable } from "node:stream";
import { captureOutput } from "../test-output.ts";
import { closingText, frameWidth, log, note, withGutter, wrapInGutter } from "./log.ts";

const stream = (isTTY: boolean, columns?: number) => {
  const chunks: string[] = [];
  const output = Object.assign(
    new Writable({
      write(chunk: Buffer | string, _encoding, done) {
        chunks.push(chunk.toString());
        done();
      },
    }),
    { isTTY },
    columns === undefined ? {} : { columns },
  );
  return { output, text: () => Bun.stripANSI(chunks.join("")) };
};

const LONG = "alpha bravo charlie delta echo foxtrot golf hotel india juliett kilo lima";

test("frameWidth is the terminal width minus the gutter, and none when piped", () => {
  expect(frameWidth(stream(true, 40).output)).toBe(37);
  expect(frameWidth(stream(false, 40).output)).toBeUndefined();
  expect(frameWidth(stream(true).output)).toBeUndefined();
});

test("wrapInGutter keeps every line whole without a width", () => {
  expect(wrapInGutter(`${LONG}\n  ${LONG}`, undefined)).toBe(`${LONG}\n  ${LONG}`);
});

test("wrapInGutter wraps inside the width and indents continuation lines two spaces past the line", () => {
  const lines = wrapInGutter(`  ${LONG}`, 30).split("\n");

  expect(lines.length).toBeGreaterThan(1);
  expect(lines.every((line) => line.length <= 30)).toBe(true);
  expect(lines[0]).toStartWith("  alpha");
  expect(lines.slice(1).every((line) => /^ {4}\S/u.test(line))).toBe(true);
  expect(lines.join(" ").replaceAll(/\s+/gu, " ").trim()).toBe(LONG);
});

test("log wraps in a terminal and keeps piped lines whole", () => {
  const terminal = stream(true, 33);
  const piped = stream(false);

  log.info(LONG, { output: terminal.output });
  log.info(LONG, { output: piped.output });

  expect(
    terminal
      .text()
      .split("\n")
      .filter((line) => line.trim() !== "").length,
  ).toBeGreaterThan(1);
  expect(piped.text()).toContain(LONG);
});

const HOSTILE = "a\u001B[2J\u001B[8mb\u009Bc\rd\u202Ee";
const SHOWN = "a^[[2J^[[8mb<U+009B>c^Md<U+202E>e";

test.each(Object.keys(log) as (keyof typeof log)[])("log.%s escapes a raw string", (level) => {
  const output = captureOutput();
  try {
    log[level](HOSTILE);
    log[level]([HOSTILE, "second line"]);
  } finally {
    output.restore();
  }
  expect(output.raw().split(SHOWN)).toHaveLength(3);
  expect(output.raw()).not.toContain("\u001B[2J");
  expect(output.raw()).not.toContain("\u001B[8m");
});

test("the frame text and a note escape a raw string", () => {
  expect(withGutter(HOSTILE)).toBe(SHOWN);
  expect(closingText(HOSTILE)).toBe(SHOWN);
  const output = captureOutput();
  try {
    note(HOSTILE, HOSTILE);
  } finally {
    output.restore();
  }
  expect(output.raw().split(SHOWN)).toHaveLength(3);
  expect(output.raw()).not.toContain("\u001B[2J");
});
