import { describe, expect, spyOn, test } from "bun:test";
import { probe, probeTerminal } from "../test-color.ts";
import {
  block,
  bold,
  escapeControl,
  escapeLine,
  headline,
  joinText,
  pad,
  printError,
  red,
  render,
  safe,
  skillName,
  oneLine,
  truncate,
  widthOf,
  wrapItems,
  type Printable,
} from "./style.ts";

const ESC = "\u001B";

const CLACK = `
  const { enforceColorPolicy } = await import(DIR + "/style.ts");
  enforceColorPolicy();
  const p = await import("@clack/prompts");
  p.log.info("hello");
`;

const BUFFER = `
  const { enforceColorPolicy } = await import(DIR + "/style.ts");
  enforceColorPolicy();
  process.stdout.write(Buffer.from("\\u001B[31mred\\u001B[39m ✓\\n"));
`;

const PAINT = `
  const { red } = await import(DIR + "/style.ts");
  process.stdout.write(red("hello").painted);
`;

const TWICE = `
  const { enforceColorPolicy } = await import(DIR + "/style.ts");
  enforceColorPolicy();
  const first = process.stdout.write;
  enforceColorPolicy();
  process.stdout.write(first === process.stdout.write ? "same" : "stacked");
`;

describe("colour level", () => {
  test("NO_COLOR turns colour off on a terminal", async () => {
    expect(await probeTerminal({}, PAINT)).toInclude(ESC);
    const out = await probeTerminal({ NO_COLOR: "1" }, PAINT);
    expect(out).toInclude("hello");
    expect(out).not.toInclude(ESC);
  });

  test("piped output has no colour without NO_COLOR", async () => {
    const out = (await probe({}, PAINT)).join("\n");
    expect(out).toInclude("hello");
    expect(out).not.toInclude(ESC);
  });
});

describe("enforceColorPolicy", () => {
  test("strips clack's own colour when colour is off", async () => {
    const out = (await probe({ NO_COLOR: "1" }, CLACK)).join("\n");
    expect(out).toInclude("hello");
    expect(out).not.toInclude(ESC);
  });

  test("leaves clack alone when colour is on", async () => {
    expect((await probe({ FORCE_COLOR: "3" }, CLACK)).join("\n")).toInclude(ESC);
  });

  test("strips colour from a chunk written as bytes", async () => {
    const out = (await probe({ NO_COLOR: "1" }, BUFFER)).join("\n");
    expect(out).toBe("red ✓\n");
  });

  test("a second call does not stack another wrapper", async () => {
    expect((await probe({ NO_COLOR: "1" }, TWICE)).join("")).toBe("same");
  });
});

describe("escapeControl", () => {
  test("shows ESC, other C0 characters, and DEL as caret markers", () => {
    expect(escapeControl(`a${ESC}[31mb\u0000c\u0007d\rE\u007F`)).toBe("a^[[31mb^@c^Gd^ME^?");
  });

  test("keeps tab and newline", () => {
    expect(escapeControl("a\tb\nc")).toBe("a\tb\nc");
  });

  test("shows C1 controls and format characters as code points", () => {
    expect(escapeControl("a\u009B31mb\u0085c")).toBe("a<U+009B>31mb<U+0085>c");
    expect(escapeControl("evil\u202Etxt.sh\u200B\u{E0041}")).toBe(
      "evil<U+202E>txt.sh<U+200B><U+E0041>",
    );
  });
});

test("skillName escapes control characters in the name", () => {
  expect(String(skillName(`evil${ESC}[2J\u202Eab`))).toBe("evil^[[2J<U+202E>ab");
});

test("escapeLine also marks tabs and newlines, so a name stays on one line", () => {
  expect(escapeLine(`a\tb\nc${ESC}`)).toBe("a^Ib^Jc^[");
  expect(String(skillName("two\nlines"))).toBe("two^Jlines");
});

test("oneLine folds a description onto one line, and drops an empty one", () => {
  expect(oneLine(" Write the\n  test first.\n")).toBe("Write the test first.");
  expect(oneLine(" \n")).toBeUndefined();
  expect(oneLine(undefined)).toBeUndefined();
});

describe("safe text", () => {
  const HOSTILE = `a${ESC}[2J${ESC}[8mb\u009Bc\rd\u202Ee`;
  const SHOWN = "a^[[2J^[[8mb<U+009B>c^Md<U+202E>e";

  test.each<[string, (value: string) => Printable]>([
    ["safe", (value) => safe`${value}`],
    ["block", block],
    ["joinText", (value) => joinText([value])],
    ["a paint", bold],
    ["skillName", skillName],
    ["headline", headline(red)],
    ["pad", (value) => pad(value, 1)],
    ["truncate", (value) => truncate(value, 99)],
    ["the head of wrapItems", (value) => wrapItems(value, [], 99)],
    ["a plain string", (value) => value],
  ])("%s escapes a raw string", (_name, make) => {
    expect(render(make(HOSTILE))).toBe(SHOWN);
  });

  test("a value with no type is escaped too", () => {
    const untyped = { toString: () => HOSTILE, painted: HOSTILE } as unknown as string;
    expect(render(untyped)).toBe(SHOWN);
    expect(render(safe`${untyped}`)).toBe(SHOWN);
  });

  test("a value in a template stays on one row, and a block keeps its lines", () => {
    expect(render(safe`from ${"a\tb\nc"}.\nNext line.`)).toBe("from a^Ib^Jc.\nNext line.");
    expect(render(safe`from ${block("a\tb\nc")}`)).toBe("from a\tb\nc");
  });

  test("safe text inside safe text is not escaped twice", () => {
    expect(render(safe`${safe`${`x${ESC}`}`} and ${joinText([block("y\nz")])}`)).toBe(
      "x^[ and y\nz",
    );
  });

  test("width and padding measure what is shown", () => {
    expect(widthOf(`a${ESC}`)).toBe(3);
    expect(render(pad(`a${ESC}`, 5))).toBe("a^[  ");
    expect(render(wrapItems("Added:", [`a${ESC}`, "b"], 11))).toBe("Added: a^[,\n  b");
  });

  test("printError escapes a raw message", () => {
    const print = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      printError(HOSTILE);
      expect(print.mock.calls).toEqual([[SHOWN]]);
    } finally {
      print.mockRestore();
    }
  });
});

const COLORED = `
  const { block, headline, red, recolored, render, safe, skillName } = await import(DIR + "/style.ts");
  const name = skillName("x\\u001B[8my");
  process.stdout.write(JSON.stringify({
    name: name.painted,
    text: String(name),
    kept: render(safe\`\${name}: \${"\\u001B[8m"}\`),
    forgotten: render(\`\${name}: \${"\\u001B[8m"}\`),
    asString: render(name.painted),
    headline: render(headline(red)(safe\`\${"bad"}\\n\${name}\`)),
    recolored: render(recolored("\\u001B[31mred\\u001B[39m \\u001B[2J")),
  }));
`;

test("with color on, only niksi's own color codes reach the terminal", async () => {
  const out = JSON.parse((await probe({ FORCE_COLOR: "3" }, COLORED)).join("\n"));
  const name = `${ESC}[36mx^[[8my${ESC}[39m`;
  expect(out).toEqual({
    name,
    text: "x^[[8my",
    kept: `${name}: ^[[8m`,
    forgotten: "x^[[8my: ^[[8m",
    asString: "^[[36mx^[[8my^[[39m",
    headline: `${ESC}[31mbad${ESC}[39m\n${name}`,
    recolored: `${ESC}[31mred${ESC}[39m ^[[2J`,
  });
});
