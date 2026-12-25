import { expect, test } from "bun:test";
import { probe } from "../test-color.ts";
import { renderPicker, type GroupPickerConfig } from "./group-picker.ts";

const SCREEN = { columns: 80, rows: 24 };

const skills = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    value: `${prefix}-${i}`,
    label: `${prefix}-${i}: 1 new commit, less than an hour old, waits for cooldown`,
  }));

const config = (groups: GroupPickerConfig["groups"]): GroupPickerConfig => ({
  message: "Select skills to update",
  groups,
  noun: "skill",
  echo: (picked, offered) => `${picked.length} of ${offered} selected`,
});

const frame = (
  picker: GroupPickerConfig,
  view: Partial<Parameters<typeof renderPicker>[1]> = {},
  screen = SCREEN,
) =>
  Bun.stripANSI(
    renderPicker(picker, { state: "active", cursor: 0, value: [], error: "", ...view }, screen),
  ).split("\n");

const twoGroups = config({
  "acme/skills": [
    { value: "alpha", label: "alpha" },
    { value: "bravo", label: "bravo" },
  ],
  "other/repo": [{ value: "charlie", label: "charlie" }],
});

test("three source groups at 80x24 all show, and every line fits", () => {
  const lines = frame(
    config({
      "acme/skills (0851120b → ac0b453d)": skills("alpha", 6),
      "/tmp/local-source": skills("bravo", 4),
      "other/repo (v1.0.0 → v2.0.0)": skills("charlie", 3),
    }),
  );

  for (const group of ["acme/skills", "/tmp/local-source", "other/repo"]) {
    expect(lines.some((line) => line.includes(group))).toBe(true);
  }
  expect(lines.length).toBeLessThanOrEqual(SCREEN.rows);
  for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(SCREEN.columns);
});

test("rows that do not fit the screen are counted, not hidden behind dots", () => {
  const lines = frame(
    config({
      "acme/skills": skills("alpha", 20),
      "other/repo": skills("bravo", 10),
    }),
  );

  expect(lines.length).toBeLessThanOrEqual(SCREEN.rows);
  expect(lines.some((line) => line.trim().endsWith("..."))).toBe(false);
  const below = lines.find((line) => line.includes("more skills"));
  expect(below).toBeDefined();
  const shown = lines.filter((line) => /(alpha|bravo)-\d+:/u.test(line)).length;
  expect(below).toContain(`↓ ${30 - shown} more skills`);
});

test("a long row is cut to the screen width instead of wrapping", () => {
  const lines = frame(
    config({
      "acme/skills": [
        { value: "long", label: `${"x".repeat(90)}: 1 new commit, 2 days old` },
        ...skills("alpha", 2),
      ],
    }),
  );

  expect(lines.filter((line) => line.includes("xxxx"))).toHaveLength(1);
  for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(SCREEN.columns);
});

test("nothing is preselected", () => {
  const lines = frame(config({ "acme/skills": skills("alpha", 3) }));

  expect(lines.join("\n")).not.toContain("◼");
});

test("after submit, the picker echoes a count", () => {
  const lines = frame(config({ "acme/skills": skills("alpha", 13) }), {
    state: "submit",
    value: Array.from({ length: 12 }, (_, i) => `alpha-${i}`),
  });

  expect(lines.at(-1)).toBe("│  12 of 13 selected");
  expect(lines).toHaveLength(3);
});

test("a long skill name is cut so the row keeps its age and cooldown mark", () => {
  const lines = frame(
    config({
      "acme/skills": [
        {
          value: "long",
          label: "a-skill-with-a-remarkably-long-descriptive-name",
          detail: ": 1 new commit, less than an hour old, waits for cooldown",
        },
      ],
    }),
  );

  const row = lines.find((line) => line.includes("a-skill-with"));
  expect(row).toEndWith(", less than an hour old, waits for cooldown");
  expect(Bun.stringWidth(row!)).toBeLessThanOrEqual(SCREEN.columns);
});

test("the picker escapes a raw string in each text it shows", () => {
  const hostile = "a\u001B[2J\u001B[8mb\u009Bc\rd\u202Ee";
  const shown = "a^[[2J^[[8mb<U+009B>c^Md<U+202E>e";
  const picker: GroupPickerConfig = {
    message: hostile,
    groups: { [hostile]: [{ value: "x", label: hostile, detail: hostile, hint: hostile }] },
    noun: "skill",
    echo: () => hostile,
  };
  const screen = { columns: 200, rows: 24 };
  const view = { cursor: 0, value: [], error: hostile };

  const active = renderPicker(picker, { state: "active", ...view }, screen);
  const failed = renderPicker(picker, { state: "error", ...view }, screen);
  const submitted = renderPicker(picker, { state: "submit", ...view }, screen);

  // The message, the group, and the label, detail, and hint of the option.
  expect(active.split(shown)).toHaveLength(6);
  expect(failed.split(shown)).toHaveLength(7);
  expect(submitted.split(shown)).toHaveLength(3);
  for (const text of [active, failed, submitted]) {
    for (const code of ["\u001B[2J", "\u001B[8m", "\u009B", "\rd", "\u202E"]) {
      expect(text).not.toContain(code);
    }
  }
});

const rowsAt = (cursor: number) => frame(twoGroups, { cursor, value: ["bravo"] }).slice(2, 7);

test("without color, a marker shows the current group line or skill row", () => {
  expect(rowsAt(0)).toEqual([
    "│  ❯ ◻ acme/skills",
    "│    │ ◻ alpha",
    "│    └ ◼ bravo",
    "│    ◻ other/repo",
    "│    └ ◻ charlie",
  ]);
  expect(rowsAt(2)).toEqual([
    "│    ◻ acme/skills",
    "│    │ ◻ alpha",
    "│  ❯ └ ◼ bravo",
    "│    ◻ other/repo",
    "│    └ ◻ charlie",
  ]);
});

test("a picker whose group lines are headings marks the current row in its indent", () => {
  const rows = frame({ ...twoGroups, selectableGroups: false }, { cursor: 1 }).slice(2, 7);

  expect(rows).toEqual([
    "│  acme/skills",
    "│  ❯ ◻ alpha",
    "│    ◻ bravo",
    "│  other/repo",
    "│    ◻ charlie",
  ]);
});

test.each([80, 50])("at %i columns, long rows keep the marker and fit", (columns) => {
  const picker = config({
    [`acme/${"deep/".repeat(20)}skills (v1.0.0 → v1.1.0)`]: skills("alpha", 30),
  });

  for (let cursor = 0; cursor <= 30; cursor++) {
    const lines = frame(picker, { cursor }, { columns, rows: 24 });
    expect(lines.filter((line) => line.includes("❯"))).toHaveLength(1);
    expect(Math.max(...lines.map((line) => Bun.stringWidth(line)))).toBeLessThanOrEqual(columns);
  }
});

test("a terminal without Unicode shows > as the marker", async () => {
  const lines = await probe(
    { TERM: "linux", NO_COLOR: "1" },
    `const { renderPicker } = await import(DIR + "/group-picker.ts");
    const groups = { "acme/skills": [{ value: "alpha", label: "alpha" }] };
    const picker = { message: "Select", groups, noun: "skill", echo: () => "" };
    const view = { state: "active", cursor: 1, value: [], error: "" };
    console.log(renderPicker(picker, view, { columns: 80, rows: 24 }));`,
  );

  expect(lines[2]).toBe("|    [ ] acme/skills");
  expect(lines[3]).toMatch(/^\| {2}> \S \[ \] alpha$/u);
});
