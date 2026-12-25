import type { Key } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { type CANCEL_SYMBOL, getColumns, getRows, Prompt, type State } from "@clack/core";
import * as p from "@clack/prompts";
import { plural } from "../core/plural.ts";
import { GUIDE_WIDTH, hiddenLine, windowOf, type Screen } from "./group-picker.ts";
import { wrapInGutter } from "./log.ts";
import {
  bold,
  cyan,
  dim,
  green,
  holdsControl,
  joinText,
  oneLine,
  orange,
  pad,
  recolored,
  render,
  safe,
  truncate,
  widthOf,
  type Printable,
  type SafeText,
} from "./style.ts";

// `value` stays raw, because the caller compares it. The rest is what the person sees.
export interface Choice<T extends string = string> {
  value: T;
  label: Printable;
  // Tells apart two choices with the same label, such as a path.
  detail?: Printable;
  hint?: Printable;
  disabled?: boolean;
}

export interface SearchPickerConfig<T extends string = string> {
  message: Printable;
  options: Choice<T>[];
  noun: string;
  required: boolean;
  initialValues?: T[];
  // How the answer reads after submit. Without it, the labels of the selected rows.
  echo?: (picked: T[]) => Printable;
}

export interface SearchView<T extends string = string> {
  state: State;
  error: string;
  query: string;
  focused: T | undefined;
  value: T[];
}

const MARKER = p.unicodeOr("❯", ">");
const CARET = p.unicodeOr("▏", "_");
const SEARCH = "Search: ";
const BRACKETED_PASTE_ON = "\u001B[?2004h";
const BRACKETED_PASTE_OFF = "\u001B[?2004l";
const FULL_WIDTH_SPACE = "\u3000";
// The first one that fits the width shows.
const HINTS = [
  "type to filter • ↑/↓ move • Space: select • Ctrl+A: all shown • Enter: confirm",
  "type to filter • ↑/↓ move • Space: select • Ctrl+A: all • Enter: confirm",
  "↑/↓ move • Space: select • Ctrl+A: all • Enter: confirm",
  "Space: select • Ctrl+A: all • Enter: confirm",
  "Space: select • Enter: confirm",
];
const HEAD_WIDTH = widthOf(MARKER) + widthOf(p.S_CHECKBOX_INACTIVE) + 2;
const MIN_DETAIL_WIDTH = 12;
// One line counts the rows hidden above the list, and one the rows below it.
const HIDDEN_COUNTS = 2;
const MIN_LIST = 1 + HIDDEN_COUNTS;

const contains = (text: Printable | undefined, query: string): boolean =>
  String(text ?? "")
    .toLowerCase()
    .includes(query.toLowerCase());

// The rest of a row counts only when no label matches, so a name never drowns in rows that mention it.
const matching = <T extends string>(options: Choice<T>[], query: string): Choice<T>[] => {
  const named = options.filter(({ label }) => contains(label, query));
  return named.length > 0
    ? named
    : options.filter(({ detail, hint }) => contains(detail, query) || contains(hint, query));
};

const selectable = <T extends string>(options: Choice<T>[]): T[] =>
  options.filter(({ disabled }) => disabled !== true).map(({ value }) => value);

interface Selection<T extends string> extends Pick<SearchView<T>, "query" | "focused" | "value"> {
  // The text so far of a paste that has not ended.
  pasted?: string | undefined;
}

const filtered = <T extends string>(
  options: Choice<T>[],
  view: Selection<T>,
  query: string,
): Selection<T> => ({ ...view, query, focused: selectable(matching(options, query))[0] });

const toggled = <T extends string>(value: T[], targets: T[]): T[] =>
  targets.every((target) => value.includes(target))
    ? value.filter((item) => !targets.includes(item))
    : [...new Set([...value, ...targets])];

interface Picking<T extends string> {
  options: Choice<T>[];
  isCurrentRowShown: () => boolean;
}

const afterKey = <T extends string>(
  { options, isCurrentRowShown }: Picking<T>,
  view: Selection<T>,
  char: string | undefined,
  key: Key,
): Selection<T> => {
  const { query, focused, value, pasted } = view;
  if (key.name === "paste-start") return { ...view, pasted: "" };
  if (key.name === "paste-end") {
    const typed = oneLine(query + (pasted ?? "")) ?? "";
    return { ...filtered(options, view, typed), pasted: undefined };
  }
  if (pasted !== undefined) {
    const text = (char ?? "").replace(/\s/u, " ");
    return holdsControl(text) ? view : { ...view, pasted: pasted + text };
  }
  const offered = selectable(matching(options, query));
  if (key.name === "up" || key.name === "down") {
    const step = key.name === "up" ? -1 : 1;
    const next = focused === undefined ? 0 : offered.indexOf(focused) + step;
    return { ...view, focused: offered.at(next % offered.length) };
  }
  if (key.name === "space" || char === FULL_WIDTH_SPACE) {
    return focused === undefined || !isCurrentRowShown()
      ? view
      : { ...view, value: toggled(value, [focused]) };
  }
  if (key.ctrl) return key.name === "a" ? { ...view, value: toggled(value, offered) } : view;
  if (key.name === "backspace") {
    return query === "" ? view : filtered(options, view, [...query].slice(0, -1).join(""));
  }
  if (char === undefined || char === "" || key.meta || holdsControl(char)) return view;
  return filtered(options, view, query + char);
};

interface RowLayout {
  width: number;
  // Where the hints start.
  column: number;
}

const wholeName = <T extends string>({ label, detail }: Choice<T>): SafeText =>
  detail === undefined ? safe`${label}` : safe`${label}  ${detail}`;

const layoutOf = <T extends string>(rows: Choice<T>[], width: number): RowLayout => ({
  width: Math.max(width - HEAD_WIDTH, 1),
  column: Math.min(Math.max(...rows.map((row) => widthOf(wholeName(row)))), Math.floor(width / 2)),
});

// A long detail loses its middle, so the hint stays in view.
const fittedName = <T extends string>(
  choice: Choice<T>,
  { width, column }: RowLayout,
): SafeText => {
  const { label, detail } = choice;
  if (detail === undefined) return truncate(label, width);
  const room = Math.max(column - widthOf(label) - 2, MIN_DETAIL_WIDTH);
  return truncate(safe`${label}  ${truncate(detail, room, { position: "middle" })}`, width);
};

const renderRow = <T extends string>(
  choice: Choice<T>,
  view: SearchView<T>,
  layout: RowLayout,
): SafeText => {
  const { value, hint, disabled } = choice;
  const marker = value === view.focused ? cyan(MARKER) : pad("", widthOf(MARKER));
  const box = view.value.includes(value)
    ? green(p.S_CHECKBOX_SELECTED)
    : dim(p.S_CHECKBOX_INACTIVE);
  const head = safe`${marker} ${disabled ? pad("", widthOf(p.S_CHECKBOX_INACTIVE)) : box} `;
  const fitted = fittedName(choice, layout);
  const name = disabled ? dim(fitted) : fitted;
  const start = Math.max(widthOf(name), layout.column) + 2;
  // The hint takes only what the name leaves, so what a name shows does not depend on its hint.
  if (hint === undefined || start >= layout.width) return safe`${head}${name}`;
  const fittedHint = truncate(hint, layout.width - start, { preferTruncationOnSpace: true });
  return safe`${head}${pad(name, start)}${dim(fittedHint)}`;
};

// When the current row cuts its name, these lines under it show all of it.
const wholeNameLines = <T extends string>(choice: Choice<T>, layout: RowLayout): SafeText[] => {
  const whole = wholeName(choice);
  if (widthOf(fittedName(choice, layout)) === widthOf(whole)) return [];
  return wrapInGutter(render(whole), layout.width)
    .split("\n")
    .map((line) => safe`${pad("", HEAD_WIDTH)}${dim(recolored(line))}`);
};

interface RowList<T extends string> {
  rows: Choice<T>[];
  cursor: number;
  layout: RowLayout;
  under: SafeText[];
}

const rowList = <T extends string>(
  options: Choice<T>[],
  view: Pick<SearchView<T>, "query" | "focused">,
  width: number,
): RowList<T> => {
  const rows = matching(options, view.query);
  const focused = rows.findIndex(({ value }) => value === view.focused);
  const layout = layoutOf(rows, width);
  return {
    rows,
    cursor: Math.max(focused, 0),
    layout,
    under: focused === -1 ? [] : wholeNameLines(rows[focused]!, layout),
  };
};

const renderRows = <T extends string>(
  { rows, cursor, layout, under }: RowList<T>,
  view: SearchView<T>,
  { height, noun }: { height: number; noun: string },
): SafeText[] => {
  const size = height - under.length;
  if (size < MIN_LIST && rows.length > size) {
    const around = rows.slice(Math.min(cursor, rows.length - Math.max(size, 1)));
    const lines = around.map((row) => renderRow(row, view, layout));
    return lines.toSpliced(around.indexOf(rows[cursor]!) + 1, 0, ...under).slice(0, height);
  }
  const { start, end } = windowOf(rows.length, cursor, size);
  const shown = rows.slice(start, end).map((row) => renderRow(row, view, layout));
  return [
    ...hiddenLine(start, "↑", noun),
    ...shown.toSpliced(cursor - start + 1, 0, ...under),
    ...hiddenLine(rows.length - end, "↓", noun),
  ];
};

const countLine = <T extends string>(
  { options, noun }: SearchPickerConfig<T>,
  { query, value }: SearchView<T>,
): string => {
  const count = matching(options, query).length;
  const matches = `${count} of ${options.length} ${count === 1 ? "matches" : "match"}`;
  return `${query === "" ? plural(options.length, noun) : matches} • ${value.length} selected`;
};

const picksOf = <T extends string>(
  { options, echo }: SearchPickerConfig<T>,
  value: T[],
): Printable => {
  if (value.length === 0) return "none";
  if (echo) return echo(value);
  return joinText(options.filter((option) => value.includes(option.value)).map(wholeName));
};

const footerLines = (view: SearchView, width: number): SafeText[] => {
  if (view.state !== "error") {
    const hints = HINTS.find((line) => widthOf(line) <= width) ?? HINTS.at(-1)!;
    return [safe`${cyan(p.S_BAR)}  ${dim(hints)}`, cyan(p.S_BAR_END)];
  }
  const [problem = "", ...details] = wrapInGutter(render(view.error), width).split("\n");
  return [
    safe`${orange(p.S_BAR_END)}  ${orange(problem)}`,
    ...details.map((line) => safe`   ${orange(line)}`),
  ];
};

const contentWidth = ({ columns }: Screen): number => Math.max(columns - GUIDE_WIDTH, 1);

// The search line and the empty last line are always there.
const spareHeight = <T extends string>({ rows }: Screen, { under }: RowList<T>): number =>
  rows - 2 - (1 + under.length);

// The current row counts as shown when its whole name is on the screen.
const isCurrentRowShown = <T extends string>(
  { options }: SearchPickerConfig<T>,
  view: Pick<SearchView<T>, "query" | "focused">,
  screen: Screen,
): boolean =>
  contentWidth(screen) > HEAD_WIDTH &&
  spareHeight(screen, rowList(options, view, contentWidth(screen))) >= 0;

const renderOpen = <T extends string>(
  config: SearchPickerConfig<T>,
  view: SearchView<T>,
  screen: Screen,
): string => {
  const width = contentWidth(screen);
  const failed = view.state === "error";
  const bar = (failed ? orange : cyan)(p.S_BAR);
  const framed = (line: Printable): SafeText => safe`${bar}  ${line}`;
  const room = Math.max(width - widthOf(SEARCH) - widthOf(CARET), 1);
  const query = view.query === "" ? "" : bold(truncate(view.query, room, { position: "middle" }));

  const guide = dim(p.S_BAR);
  const title = safe`${recolored(p.symbol(view.state))}  ${config.message}`;
  const search = framed(safe`${SEARCH}${query}${cyan(CARET)}`);
  const count = framed(countLine(config, view));
  const footer = footerLines(view, width);
  const last = safe``;

  const list = rowList(config.options, view, width);
  const hiddenCounts = Array.from({ length: HIDDEN_COUNTS }, () => safe``);
  // What a short terminal keeps, the most important first.
  const optional = failed
    ? [...footer, ...hiddenCounts, title, count, bar, guide]
    : [...hiddenCounts, title, count, ...footer.toReversed(), bar, guide];
  const kept = new Set([
    search,
    last,
    ...optional.slice(0, Math.max(spareHeight(screen, list), 0)),
  ]);
  const above = [guide, title, search].filter((line) => kept.has(line));
  const below = [bar, count, ...footer, last].filter((line) => kept.has(line));
  const height = Math.max(screen.rows - above.length - below.length, 1);
  const none = `No ${config.noun} matches. Press Backspace to widen the search.`;
  const shown =
    list.rows.length === 0
      ? wrapInGutter(none, width).split("\n").map(dim).slice(0, height)
      : renderRows(list, view, { height, noun: config.noun });
  return [...above, ...shown.map(framed), ...below]
    .map((line) => truncate(line, screen.columns).painted)
    .join("\n");
};

export const renderSearchPicker = <T extends string>(
  config: SearchPickerConfig<T>,
  view: SearchView<T>,
  screen: Screen,
): string => {
  if (view.state !== "submit" && view.state !== "cancel") return renderOpen(config, view, screen);
  const guide = dim(p.S_BAR).painted;
  const wrapped = (text: Printable): string[] =>
    wrapInGutter(render(text), screen.columns - GUIDE_WIDTH).split("\n");
  const framed = (lines: string[]): string[] => lines.map((line) => `${guide}  ${line}`);
  const [title = "", ...rest] = wrapped(config.message);
  const header = [guide, `${p.symbol(view.state)}  ${title}`, ...framed(rest)];
  if (view.state === "cancel") return [...header, guide].join("\n");
  const picks = wrapped(picksOf(config, view.value)).map((line) => dim(recolored(line)).painted);
  return [...header, ...framed(picks)].join("\n");
};

class SearchPrompt<T extends string> extends Prompt<T[]> {
  pasting = false;

  protected override _shouldSubmit(): boolean {
    return !this.pasting;
  }

  // A paste changes nothing on the screen until it ends. After a resize there is no frame to keep.
  keptFrame(): string | undefined {
    const frame: string = this["_prevFrame"];
    return this.pasting && this.state === "active" && frame !== "" ? frame : undefined;
  }

  // Clack compares its last frame line by line, but a new width may have wrapped or cut those lines.
  forgetFrame(): void {
    const columns = Math.max(getColumns(this.output), 1);
    const frame: string = this["_prevFrame"];
    const height = frame
      .split("\n")
      .reduce((sum, line) => sum + Math.max(Math.ceil(widthOf(recolored(line)) / columns), 1), 0);
    this.output.write(`\r${height > 1 ? `\u001B[${height - 1}A` : ""}\u001B[J`);
    this["_prevFrame"] = "";
  }
}

export const searchPicker = async <T extends string>(
  config: SearchPickerConfig<T>,
  streams: { input?: Readable; output?: Writable } = {},
): Promise<T[] | typeof CANCEL_SYMBOL> => {
  const { options, noun, required, initialValues = [] } = config;
  const output = streams.output ?? process.stdout;
  let selection: Selection<T> = {
    query: "",
    focused: selectable(options)[0],
    value: initialValues,
  };
  const screen = (): Screen => ({ columns: getColumns(output), rows: getRows(output) });
  const picking: Picking<T> = {
    options,
    isCurrentRowShown: () => isCurrentRowShown(config, selection, screen()),
  };
  const prompt: SearchPrompt<T> = new SearchPrompt<T>(
    {
      ...streams,
      validate: (value) =>
        required && (value === undefined || value.length === 0)
          ? `Select at least one ${noun}. Space selects, Enter confirms.`
          : undefined,
      render(): string {
        const view = { state: this.state, error: this.error, ...selection };
        return prompt.keptFrame() ?? renderSearchPicker(config, view, screen());
      },
    },
    false,
  );
  prompt.value = selection.value;
  prompt.on("key", (char, key) => {
    selection = afterKey(picking, selection, char, key);
    prompt.value = selection.value;
    prompt.pasting = selection.pasted !== undefined;
  });
  const forgetFrame = (): void => prompt.forgetFrame();
  // Before Clack's own listener, which repaints.
  output.on("resize", forgetFrame);
  output.write(BRACKETED_PASTE_ON);
  try {
    return (await prompt.prompt()) ?? [];
  } finally {
    output.write(BRACKETED_PASTE_OFF);
    output.off("resize", forgetFrame);
  }
};
