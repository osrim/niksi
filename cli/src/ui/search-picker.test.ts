import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { isCancel } from "@clack/core";
import {
  renderSearchPicker,
  searchPicker,
  type Choice,
  type SearchPickerConfig,
  type SearchView,
} from "./search-picker.ts";

const DOWN = "\u001B[B";
const UP = "\u001B[A";
const ENTER = "\r";
const CTRL_A = "\u0001";
const CTRL_C = "\u0003";
const BACKSPACE = "\u007F";

const pasteOf = (text: string): string => `\u001B[200~${text}\u001B[201~`;

const LONG =
  "Turns a rough idea into a plan, a design, and a list of small steps, then keeps a glossary.";

const config: SearchPickerConfig = {
  message: "Select skills to add",
  noun: "skill",
  required: true,
  options: [
    { value: "ask", label: "ask", hint: "Says which skill fits, such as tdd." },
    { value: "grill-me", label: "grill-me", hint: "A relentless interview." },
    { value: "grill-docs", label: "grill-docs", hint: "An interview that writes notes." },
    { value: "grilling", label: "grilling", hint: "installed", disabled: true },
    { value: "plan", label: "plan", hint: LONG },
    { value: "tdd", label: "tdd", hint: "Write the test first." },
  ],
};

// What a terminal shows, for the control codes that Clack and the picker write.
class FakeScreen {
  private lines = [""];
  private row = 0;
  private column = 0;

  constructor(
    private size: { columns: number; rows: number },
    private readonly reflows: boolean,
  ) {}

  text(): string[] {
    return this.lines.slice(-this.size.rows).map((line) => line.trimEnd());
  }

  resize(size: { columns: number; rows: number }): void {
    const fit = (line: string): string[] =>
      this.reflows
        ? (line.trimEnd().match(new RegExp(`.{1,${size.columns}}`, "gu")) ?? [""])
        : [line.slice(0, size.columns)];
    const above = this.lines.slice(0, this.row).flatMap(fit);
    this.lines = [...above, ...this.lines.slice(this.row).flatMap(fit)];
    this.row = above.length;
    this.size = size;
  }

  write(text: string): void {
    // oxlint-disable-next-line no-control-regex -- it reads terminal control codes.
    for (const [part, count, code] of text.matchAll(/\u001B\[([?\d;]*)([A-Za-z])|[^]/gu)) {
      if (code === undefined) this.put(part);
      else this.control(code, count === "" ? 1 : Number(count));
    }
  }

  private control(code: string, count: number): void {
    const top = Math.max(this.lines.length - this.size.rows, 0);
    if (code === "A") this.row = Math.max(this.row - count, top);
    if (code === "B") this.row = Math.min(this.row + count, this.lines.length - 1);
    if (code === "C") this.column += count;
    if (code === "D") this.column = Math.max(this.column - count, 0);
    if (code === "G") this.column = 0;
    if (code === "K") this.lines[this.row] = "";
    if (code === "J") {
      this.lines.length = this.row + 1;
      this.lines[this.row] = this.lines[this.row]!.slice(0, this.column);
    }
  }

  private put(char: string): void {
    if (char === "\r") {
      this.column = 0;
      return;
    }
    if (char === "\n" || this.column === this.size.columns) {
      this.row++;
      this.column = 0;
      this.lines[this.row] ??= "";
      if (char === "\n") return;
    }
    const line = this.lines[this.row]!.padEnd(this.column);
    this.lines[this.row] = line.slice(0, this.column) + char + line.slice(this.column + 1);
    this.column++;
  }
}

type Random = (min: number, max: number) => number;

// Repeats the same numbers for a seed, so a failure repeats too.
const randomFrom = (seed: number): Random => {
  let state = seed;
  return (min, max) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return min + ((state >>> 8) % (max - min + 1));
  };
};

const word = (random: Random, length: number): string =>
  Array.from({ length }, () => "abcdefghij-"[random(0, 10)]).join("");

// Two choices with one name, whose paths differ in one part anywhere.
const pathPair = (random: Random): Choice[] => {
  const label = `z${word(random, random(1, 63))}`;
  const parts = Array.from({ length: random(1, 8) }, () => word(random, random(1, 24)));
  const at = random(0, parts.length - 1);
  const hint = word(random, random(1, 90));
  return ["1", "2"].map((mark) => {
    const detail = parts.with(at, `${parts[at]}${mark}`).join("/");
    return { value: detail, label, detail, hint };
  });
};

const nameOf = ({ label, detail = "" }: Choice): string => `${label}${detail}`;

// With their boxes, the names and paths fill the width exactly.
const exactFit = (columns: number): Choice[] =>
  ["a", "b"].map((end) => ({
    value: end,
    label: "x".repeat(columns - 20),
    detail: `src/tools-${end}`,
    hint: "Same.",
  }));

// The current row without spaces, or the whole name under it when the row cuts it.
const currentName = (lines: string[]): string => {
  const cells = lines.map((line) => line.replace(/^│ {2}/u, ""));
  const current = cells.findIndex((line) => line.startsWith("❯"));
  if (current === -1) return "";
  const after = cells.slice(current + 1);
  const end = after.findIndex((line) => !/^ {4}(?! *◻| *◼)\s*\S/u.test(line));
  const under = after.slice(0, end === -1 ? after.length : end);
  const shown = under.length === 0 ? [cells[current]!.slice(4)] : under;
  return shown.join("").replaceAll(/\s/gu, "");
};

describe("keys", () => {
  let input: PassThrough;
  let output: PassThrough & { columns: number; rows: number };
  let written: string;

  beforeEach(() => {
    input = new PassThrough();
    output = Object.assign(new PassThrough(), { columns: 80, rows: 24 });
    written = "";
    output.on("data", (chunk) => (written += String(chunk)));
  });

  afterEach(() => {
    input.destroy();
    output.destroy();
  });

  const open = (over: Partial<SearchPickerConfig> = {}) =>
    searchPicker({ ...config, ...over }, { input, output });

  // Returns what the picker drew for these keys.
  const press = async (...keys: string[]): Promise<string> => {
    written = "";
    for (const key of keys) {
      input.write(key);
      await new Promise(setImmediate);
    }
    return Bun.stripANSI(written);
  };

  test("typing filters the rows, counts the matches, and selects nothing", async () => {
    const answer = open();

    const shown = await press(..."grill");

    expect(shown).toContain("3 of 6 match • 0 selected");
    await press(" ", ENTER);
    expect(await answer).toEqual(["grill-me"]);
  });

  test("a and i only filter", async () => {
    const answer = open();

    expect(await press("a", "i")).not.toContain("1 selected");
    await press(BACKSPACE, BACKSPACE, " ", ENTER);
    expect(await answer).toEqual(["ask"]);
  });

  test("a word past the visible part of a description finds its skill", async () => {
    const answer = open();

    expect(await press(..."GLOSSARY")).toContain("1 of 6 matches");
    await press(" ", ENTER);
    expect(await answer).toEqual(["plan"]);
  });

  test("a name that matches leaves out the skills that only mention it", async () => {
    const answer = open();
    expect(await press(..."tdd")).toContain("1 of 6 matches • 0 selected");
    await press(" ", ENTER);
    expect(await answer).toEqual(["tdd"]);
  });

  test("a path that matches does not hide the descriptions that match", async () => {
    const options = [
      { value: "glossary/foo", label: "twin", detail: "glossary/foo", hint: "One." },
      { value: "other/foo", label: "twin", detail: "other/foo", hint: "Two." },
      { value: "zebra", label: "zebra", hint: "Find our glossary." },
    ];
    const answer = open({ options });

    const shown = await press(..."glossary");

    expect(shown).toContain("2 of 3 match");
    expect(shown).toContain("zebra");
    await press(CTRL_C);
    await answer;
  });

  test("a selection survives a change of filter, and the count shows it", async () => {
    const answer = open();

    await press(..."plan", " ", ...Array(4).fill(BACKSPACE));
    expect(await press(..."tdd")).toContain("1 of 6 matches • 1 selected");
    expect(await press(" ")).toContain("1 of 6 matches • 2 selected");
    await press(ENTER);
    expect(await answer).toEqual(["plan", "tdd"]);
  });

  test("Ctrl+A selects the matches that are not held, and a second one clears them", async () => {
    const answer = open();

    await press(..."plan", " ", ...Array(4).fill(BACKSPACE));
    expect(await press(..."grill", CTRL_A)).toContain("3 of 6 match • 3 selected");
    expect(await press(CTRL_A)).toContain("3 of 6 match • 1 selected");
    await press(CTRL_A, ENTER);
    expect(await answer).toEqual(["plan", "grill-me", "grill-docs"]);
  });

  test("the arrows skip a held row and wrap around", async () => {
    const answer = open();
    await press(DOWN, DOWN, DOWN, " ", UP, " ", DOWN, DOWN, DOWN, " ", ENTER);
    expect(await answer).toEqual(["plan", "grill-docs", "ask"]);
  });

  test("Enter with nothing marked keeps the prompt open and says what to do", async () => {
    const answer = open();

    expect(await press(ENTER)).toContain("Select at least one skill. Space selects");
    expect(await press(DOWN)).toContain("Enter: confirm");
    await press(" ", ENTER);
    expect(await answer).toEqual(["grill-me"]);
  });

  test("Enter with nothing marked answers with nothing when no choice is required", async () => {
    const answer = open({ required: false });
    await press(ENTER);
    expect(await answer).toEqual([]);
  });

  test("a filter that matches nothing says so, and Space and Ctrl+A select nothing", async () => {
    const answer = open({ required: false });

    const shown = await press(..."zzz", " ", CTRL_A);

    expect(shown).toContain("No skill matches.");
    expect(shown).toContain("0 of 6 match • 0 selected");
    await press(ENTER);
    expect(await answer).toEqual([]);
  });

  test("a filter that matches only held rows leaves nothing to select", async () => {
    const answer = open({ required: false });
    await press(..."grilling", " ", CTRL_A, ENTER);
    expect(await answer).toEqual([]);
  });

  test("a paste is one piece of search text: its spaces select nothing, its line breaks submit nothing", async () => {
    const answer = open({ initialValues: ["tdd"] });

    const shown = await press(...pasteOf("  write the\r\n"));
    expect(shown).toContain("Search: write the▏");
    expect(shown).toContain("1 of 6 matches • 1 selected");
    expect(await press(...pasteOf(" test\n"))).toContain("Search: write the test▏");
    await press(ENTER);
    expect(await answer).toEqual(["tdd"]);
  });

  test("a paste draws the picker once, however long it is", async () => {
    let drawn = 0;
    const counted = {
      ...config,
      get message() {
        drawn++;
        return config.message;
      },
    };
    const answer = searchPicker(counted, { input, output });
    drawn = 0;

    await press(pasteOf("x".repeat(500)));
    expect(drawn).toBe(1);

    input.write("\u001B[200~abc");
    output.emit("resize");
    expect(drawn).toBe(2);
    await press(CTRL_C);
    expect(isCancel(await answer)).toBe(true);
  });

  test("a paste that spells a key name only searches", async () => {
    const answer = open();
    expect(await press(pasteOf("escape"))).toContain("Search: escape▏");
    await press(CTRL_C);
    expect(isCancel(await answer)).toBe(true);
  });

  test("the terminal marks pastes only while the prompt is open", async () => {
    for (const key of [CTRL_C, ENTER]) {
      written = "";
      const answer = open({ initialValues: ["tdd"] });
      expect(written.split("\u001B[?2004h")).toHaveLength(2);
      expect(written).not.toContain("\u001B[?2004l");
      input.write(key);
      await answer;
      expect(written.split("\u001B[?2004l")).toHaveLength(2);
    }
    expect(output.listenerCount("resize")).toBe(0);
  });

  test("Space changes the current row only when the screen shows all of its name", async () => {
    const random = randomFrom(7);
    let changed = 0;
    let refused = 0;
    for (let round = 0; round < 400; round++) {
      const size = { columns: random(5, 90), rows: random(2, 12) };
      const screen = new FakeScreen(size, false);
      Object.assign(output, size);
      const draw = (chunk: Buffer): void => screen.write(String(chunk));
      output.on("data", draw);
      const twins = pathPair(random);
      const options = [...twins, ...config.options.filter(({ disabled }) => disabled !== true)];
      const answer = open({ options });

      const query = random(0, 1) === 0 ? String(twins[0]!.label).slice(0, 3) : "";
      await press(...query, ...Array(random(0, 3)).fill(DOWN), ...(random(0, 1) ? [ENTER] : []));
      const before = screen.text();
      await press(" ", ENTER);
      const isChanged = await Promise.race([answer, new Promise(setImmediate)]);

      if (Array.isArray(isChanged)) {
        changed++;
        const picked = options.find(({ value }) => value === isChanged[0])!;
        expect(before.some((line) => line.startsWith("│  Se"))).toBe(true);
        expect(currentName(before)).toStartWith(nameOf(picked));
      } else {
        refused++;
        await press(CTRL_C);
        await answer;
      }
      output.off("data", draw);
    }
    expect(changed).toBeGreaterThan(50);
    expect(refused).toBeGreaterThan(50);
  });

  test("on a screen too small for the whole error, Space still selects a row in view", async () => {
    const size = { columns: 24, rows: 5 };
    const screen = new FakeScreen(size, false);
    Object.assign(output, size);
    output.on("data", (chunk) => screen.write(String(chunk)));
    const answer = open();

    await press(..."grill", ENTER);

    expect(screen.text()).toContain("│  Search: grill▏");
    expect(screen.text().some((line) => line.includes("❯ ◻ grill-me"))).toBe(true);
    expect(screen.text().join("\n")).toContain("└  Select at least one");
    await press(" ", ENTER);
    expect(await answer).toEqual(["grill-me"]);
  });

  test.each([
    ["cuts", false],
    ["wraps", true],
  ])("after a resize, a terminal that %s long lines shows the whole picker", async (_, reflows) => {
    const screen = new FakeScreen({ columns: 80, rows: 24 }, reflows);
    output.on("data", (chunk) => screen.write(String(chunk)));
    const resize = async (columns: number): Promise<void> => {
      Object.assign(output, { columns });
      screen.resize({ columns, rows: 24 });
      output.emit("resize");
      await new Promise(setImmediate);
    };
    screen.write(`${"above\n".repeat(6)}`);
    const hint = LONG.slice(0, 60);
    const names = ["grill-me", "grill-docs", "grilling"];
    const options = names.map((name) => ({ value: name, label: name, hint }));
    const answer = open({ options });
    const shown = (focused: string): void => {
      const text = screen.text();
      expect(text.filter((line) => line.includes("Search:"))).toEqual(["│  Search: grill▏"]);
      expect(text.filter((line) => line.includes("◻"))).toHaveLength(3);
      expect(text.some((line) => line.includes(`❯ ◻ ${focused}`))).toBe(true);
      expect(text.filter((line) => line.includes("3 of 3 match"))).toHaveLength(1);
      if (reflows) expect(text.filter((line) => line === "above")).toHaveLength(6);
    };

    await press(..."grill");
    await resize(55);
    shown("grill-me");
    await press(DOWN);
    shown("grill-docs");
    await resize(80);
    shown("grill-docs");
    await press(DOWN);
    shown("grilling");

    await press(CTRL_C);
    await answer;
  });

  test("the initial values start selected", async () => {
    const answer = open({ initialValues: ["tdd"] });
    await press(ENTER);
    expect(await answer).toEqual(["tdd"]);
  });

  test("Ctrl+C cancels", async () => {
    const answer = open();
    await press(CTRL_C);
    expect(isCancel(await answer)).toBe(true);
  });
});

describe("screen", () => {
  const SMALL = { columns: 80, rows: 24 };
  const WIDE = { columns: 140, rows: 40 };

  const frame = (
    over: Partial<SearchPickerConfig> = {},
    view: Partial<SearchView> = {},
    screen = SMALL,
  ): string[] => {
    const options = over.options ?? config.options;
    return Bun.stripANSI(
      renderSearchPicker(
        { ...config, ...over },
        {
          state: "active",
          error: "",
          query: "",
          focused: options.find((option) => option.disabled !== true)?.value,
          value: [],
          ...view,
        },
        screen,
      ),
    ).split("\n");
  };

  const many = Array.from({ length: 38 }, (_, i) => ({
    value: `skill-${i}`,
    label: `skill-${i}`,
    hint: LONG.repeat(2),
  }));

  test("it reads as the approved design", () => {
    const lines = frame({}, { query: "grill", focused: "grill-docs", value: ["grill-docs"] });

    expect(lines).toEqual([
      "│",
      "◆  Select skills to add",
      "│  Search: grill▏",
      "│    ◻ grill-me    A relentless interview.",
      "│  ❯ ◼ grill-docs  An interview that writes notes.",
      "│      grilling    installed",
      "│",
      "│  3 of 6 match • 1 selected",
      "│  type to filter • ↑/↓ move • Space: select • Ctrl+A: all • Enter: confirm",
      "└",
      "",
    ]);
    expect(frame({}, {}, WIDE).at(-3)).toBe(
      "│  type to filter • ↑/↓ move • Space: select • Ctrl+A: all shown • Enter: confirm",
    );
  });

  test("at 80x24, 38 skills fit, no row wraps, and the hidden rows are counted", () => {
    for (const focused of ["skill-0", "skill-20", "skill-37"]) {
      const lines = frame({ options: many }, { focused });

      expect(lines.length).toBeLessThanOrEqual(24);
      for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(80);
      const shown = lines.filter((line) => line.includes("skill-")).length;
      const hidden = lines
        .map((line) => /[↑↓] (\d+) more skills?$/u.exec(line)?.[1])
        .reduce((sum, count) => sum + Number(count ?? 0), 0);
      expect(shown + hidden).toBe(38);
      expect(lines.some((line) => line.includes(`❯ ◻ ${focused} `))).toBe(true);
    }
    expect(frame({ options: many })).toContain("│  38 skills • 0 selected");
  });

  test("descriptions use the width of the terminal", () => {
    for (const screen of [SMALL, WIDE]) {
      const lines = frame({ options: many }, {}, screen);
      const row = lines.find((line) => line.includes("skill-0 "))!;
      expect(row).toEndWith("…");
      expect(Bun.stringWidth(row)).toBeGreaterThan(screen.columns - 12);
    }
  });

  test.each([
    [80, 7],
    [40, 9],
    [40, 7],
    [24, 6],
    [80, 4],
  ])("at %ix%i, the search and the current row stay on the screen", (columns, rows) => {
    for (const state of ["active", "error"] as const) {
      const error = "Select at least one.";
      const view = { state, error, query: "skill", focused: "skill-20", value: ["skill-20"] };
      const lines = frame({ options: many }, view, { columns, rows });

      expect(lines.length).toBeLessThanOrEqual(rows);
      for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(columns);
      expect(lines).toContain("│  Search: skill▏");
      expect(lines.some((line) => line.includes("❯ ◼ skill-20"))).toBe(true);
      if (state === "error") expect(lines.join("\n")).toContain("└  Select at least one.");
    }
  });

  test("a narrow terminal lists the keys that fit on one line", () => {
    expect(frame({}, {}, { columns: 60, rows: 24 }).at(-3)).toBe(
      "│  ↑/↓ move • Space: select • Ctrl+A: all • Enter: confirm",
    );
    expect(frame({}, {}, { columns: 40, rows: 24 }).at(-3)).toBe(
      "│  Space: select • Enter: confirm",
    );
  });

  test.each([
    ["at the end", (part: string) => `${"shared/".repeat(12)}${part}`],
    ["in the middle", (part: string) => `${"shared/".repeat(12)}${part}${"/shared".repeat(12)}`],
  ])("the current row shows all of a long path that differs %s", (_, pathOf) => {
    const options = ["one", "two"].map((part) => ({
      value: part,
      label: "twin",
      detail: pathOf(part),
      hint: `Skill ${part}.`,
    }));
    for (const columns of [80, 40]) {
      for (const focused of ["one", "two"]) {
        const lines = frame({ options }, { focused }, { columns, rows: 24 });

        for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(columns);
        const text = lines.map((line) => line.replace(/^│\s*/u, "")).join("");
        expect(text).toContain(pathOf(focused));
        expect(text).toContain("Skill one.");
        expect(text).toContain("Skill two.");
      }
    }
    expect(frame({ options }, { state: "submit", value: ["one"] }).join("")).toContain("twin");
  });

  test("at every width, the current row tells two skills with one name apart", () => {
    const random = randomFrom(3);
    const cases = Array.from({ length: 100 }, () => pathPair(random)).concat([
      exactFit(80),
      exactFit(40),
    ]);
    for (const options of cases) {
      for (const columns of [20, 40, 41, 55, 79, 80, 81, 100, 140, random(16, 200)]) {
        for (const { value } of options) {
          const lines = frame({ options }, { focused: value }, { columns, rows: 60 });

          for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(columns);
          const picked = options.find((option) => option.value === value)!;
          expect(currentName(lines)).toStartWith(nameOf(picked));
        }
      }
    }
  });

  test("a path that fits stays on its row", () => {
    const options = [{ value: "a/twin", label: "twin", detail: "a/twin", hint: "Twin of a." }];
    expect(frame({ options }).filter((line) => line.includes("twin"))).toEqual([
      "│  ❯ ◻ twin  a/twin  Twin of a.",
    ]);
  });

  test("one long name keeps its text and leaves the other descriptions in view", () => {
    const long = "a".repeat(60);
    const lines = frame({
      options: [
        { value: long, label: long, hint: "Long one." },
        { value: "tdd", label: "tdd", hint: "Write the test first." },
      ],
    });

    expect(lines.some((line) => line.includes(`${long}  Long one.`))).toBe(true);
    expect(lines.some((line) => line.includes("Write the test first."))).toBe(true);
  });

  test("a long filter keeps its line", () => {
    for (const line of frame({}, { query: "x".repeat(200), focused: undefined })) {
      expect(Bun.stringWidth(line)).toBeLessThanOrEqual(80);
    }
  });

  test("after submit, it names the selected rows, or what the caller echoes", () => {
    const view: Partial<SearchView> = { state: "submit", value: ["plan", "tdd"] };

    expect(frame({}, view)).toEqual(["│", "◇  Select skills to add", "│  plan, tdd"]);
    expect(frame({ echo: (picked) => `${picked.length} agents` }, view).at(-1)).toBe("│  2 agents");
    expect(frame({}, { state: "submit" }).at(-1)).toBe("│  none");
  });

  test("it escapes a raw string in each text it shows", () => {
    const hostile = "a\u001B[2J\u001B[8mb\u009Bc\rd\u202Ee";
    const shown = "a^[[2J^[[8mb<U+009B>c^Md<U+202E>e";
    const options = [{ value: hostile, label: hostile, hint: hostile }];
    const render = (state: SearchView["state"], error = ""): string =>
      renderSearchPicker(
        { message: hostile, options, noun: "skill", required: true },
        { state, error, query: hostile, focused: hostile, value: [hostile] },
        { columns: 200, rows: 24 },
      );

    // The message, the filter, and the label and hint of the option.
    expect(render("active").split(shown)).toHaveLength(5);
    expect(render("error", hostile).split(shown)).toHaveLength(6);
    expect(render("submit").split(shown)).toHaveLength(3);
    for (const text of [render("active"), render("error", hostile), render("submit")]) {
      for (const code of ["\u001B[2J", "\u001B[8m", "\u009B", "\rd", "\u202E"]) {
        expect(text).not.toContain(code);
      }
    }
  });
});
