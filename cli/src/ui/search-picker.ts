import type { Key } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { type CANCEL_SYMBOL, getColumns, getRows, Prompt, type State } from "@clack/core";
import * as p from "@clack/prompts";
import { plural } from "../core/plural.ts";
import { GUIDE_WIDTH, hiddenLine, MIN_WINDOW, windowOf, type Screen } from "./group-picker.ts";
import { wrapInGutter } from "./log.ts";
import {
  bold,
  cyan,
  dim,
  green,
  holdsControl,
  joinText,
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
const FULL_WIDTH_SPACE = "\u3000";
const HINTS = "type to filter • ↑/↓ move • Space: select • Ctrl+A: all shown • Enter: confirm";
const SHORT_HINTS = HINTS.replace(" shown", "");

const contains = (text: Printable | undefined, query: string): boolean =>
  String(text ?? "")
    .toLowerCase()
    .includes(query.toLowerCase());

// A hint counts only when no label matches, so a name never drowns in rows that mention it.
const matching = <T extends string>(options: Choice<T>[], query: string): Choice<T>[] => {
  const named = options.filter(({ label }) => contains(label, query));
  return named.length > 0 ? named : options.filter(({ hint }) => contains(hint, query));
};

const selectable = <T extends string>(options: Choice<T>[]): T[] =>
  options.filter(({ disabled }) => disabled !== true).map(({ value }) => value);

type Selection<T extends string> = Pick<SearchView<T>, "query" | "focused" | "value">;

const filtered = <T extends string>(
  options: Choice<T>[],
  view: Selection<T>,
  query: string,
): Selection<T> => ({ ...view, query, focused: selectable(matching(options, query))[0] });

const toggled = <T extends string>(value: T[], targets: T[]): T[] =>
  targets.every((target) => value.includes(target))
    ? value.filter((item) => !targets.includes(item))
    : [...new Set([...value, ...targets])];

const afterKey = <T extends string>(
  options: Choice<T>[],
  view: Selection<T>,
  char: string | undefined,
  key: Key,
): Selection<T> => {
  const { query, focused, value } = view;
  const offered = selectable(matching(options, query));
  if (key.name === "up" || key.name === "down") {
    const step = key.name === "up" ? -1 : 1;
    const next = focused === undefined ? 0 : offered.indexOf(focused) + step;
    return { ...view, focused: offered.at(next % offered.length) };
  }
  if (key.name === "space" || char === FULL_WIDTH_SPACE) {
    return focused === undefined ? view : { ...view, value: toggled(value, [focused]) };
  }
  if (key.ctrl) return key.name === "a" ? { ...view, value: toggled(value, offered) } : view;
  if (key.name === "backspace") {
    return query === "" ? view : filtered(options, view, [...query].slice(0, -1).join(""));
  }
  if (char === undefined || char === "" || key.meta || holdsControl(char)) return view;
  return filtered(options, view, query + char);
};

const renderRow = <T extends string>(
  { value, label, hint, disabled }: Choice<T>,
  view: SearchView<T>,
  { width, column }: { width: number; column: number },
): SafeText => {
  const marker = value === view.focused ? cyan(MARKER) : pad("", widthOf(MARKER));
  const box = view.value.includes(value)
    ? green(p.S_CHECKBOX_SELECTED)
    : dim(p.S_CHECKBOX_INACTIVE);
  const head = safe`${marker} ${disabled ? pad("", widthOf(p.S_CHECKBOX_INACTIVE)) : box} `;
  const name = disabled ? dim(label) : safe`${label}`;
  const row = hint === undefined ? name : safe`${pad(name, column)}  ${dim(hint)}`;
  return truncate(safe`${head}${row}`, width, { preferTruncationOnSpace: true });
};

const renderRows = <T extends string>(
  config: SearchPickerConfig<T>,
  view: SearchView<T>,
  { width, height }: { width: number; height: number },
): SafeText[] => {
  const rows = matching(config.options, view.query);
  if (rows.length === 0) {
    return [dim(`No ${config.noun} matches. Press Backspace to widen the search.`)];
  }
  const cursor = Math.max(
    rows.findIndex(({ value }) => value === view.focused),
    0,
  );
  const { start, end } = windowOf(rows.length, cursor, Math.max(height, MIN_WINDOW));
  const column = Math.min(
    Math.max(...rows.map(({ label }) => widthOf(label))),
    Math.floor(width / 2),
  );
  return [
    ...hiddenLine(start, "↑", config.noun),
    ...rows.slice(start, end).map((row) => renderRow(row, view, { width, column })),
    ...hiddenLine(rows.length - end, "↓", config.noun),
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
  return joinText(
    options.filter((option) => value.includes(option.value)).map(({ label }) => label),
  );
};

export const renderSearchPicker = <T extends string>(
  config: SearchPickerConfig<T>,
  view: SearchView<T>,
  screen: Screen,
): string => {
  const width = screen.columns - GUIDE_WIDTH;
  const guide = dim(p.S_BAR).painted;
  const failed = view.state === "error";
  const open = view.state !== "submit" && view.state !== "cancel";
  const bar = open ? (failed ? orange : cyan)(p.S_BAR).painted : guide;
  const wrapped = (text: Printable): string[] => wrapInGutter(render(text), width).split("\n");
  const framed = (lines: string[]): string[] => lines.map((line) => `${bar}  ${line}`);
  const [title = "", ...rest] = wrapped(config.message);
  const header = [guide, `${p.symbol(view.state)}  ${title}`, ...framed(rest)];
  if (view.state === "cancel") return [...header, guide].join("\n");
  if (view.state === "submit") {
    const picks = wrapped(picksOf(config, view.value)).map((line) => dim(recolored(line)).painted);
    return [...header, ...framed(picks)].join("\n");
  }

  const room = width - widthOf(SEARCH) - widthOf(CARET);
  const query = truncate(view.query, room, { position: "middle" });
  const search = safe`${SEARCH}${view.query === "" ? "" : bold(query)}${cyan(CARET)}`.painted;
  const [problem = "", ...details] = wrapped(view.error);
  const footer = failed
    ? [
        safe`${orange(p.S_BAR_END)}  ${orange(problem)}`.painted,
        ...details.map((line) => `   ${orange(line).painted}`),
      ]
    : [
        ...framed(
          wrapped(widthOf(HINTS) <= width ? HINTS : SHORT_HINTS).map((line) => dim(line).painted),
        ),
        cyan(p.S_BAR_END).painted,
      ];
  const above = [...header, ...framed([search])];
  const below = [bar, ...framed([countLine(config, view)]), ...footer, ""];
  const height = screen.rows - above.length - below.length;
  const rows = renderRows(config, view, { width, height }).map((row) => row.painted);
  return [...above, ...framed(rows), ...below].join("\n");
};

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
  const prompt = new Prompt<T[]>(
    {
      ...streams,
      validate: (value) =>
        required && (value === undefined || value.length === 0)
          ? `Select at least one ${noun}. Space selects, Enter confirms.`
          : undefined,
      render() {
        const view = { state: this.state, error: this.error, ...selection };
        return renderSearchPicker(config, view, {
          columns: getColumns(output),
          rows: getRows(output),
        });
      },
    },
    false,
  );
  prompt.value = selection.value;
  prompt.on("key", (char, key) => {
    selection = afterKey(options, selection, char, key);
    prompt.value = selection.value;
  });
  return (await prompt.prompt()) ?? [];
};
