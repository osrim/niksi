import {
  type CANCEL_SYMBOL,
  GroupMultiSelectPrompt,
  getColumns,
  getRows,
  type State,
} from "@clack/core";
import * as p from "@clack/prompts";
import { plural } from "../core/plural.ts";
import { wrapInGutter } from "./log.ts";
import {
  cyan,
  dim,
  green,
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

export interface PickerOption<T extends string = string> {
  value: T;
  label: Printable;
  // Text after the label that stays whole when the row is cut to the screen width.
  detail?: Printable;
  hint?: Printable;
}

export interface GroupPickerConfig<T extends string = string> {
  message: Printable;
  groups: Record<string, PickerOption<T>[]>;
  // How the line of a group reads. Without it, the line is the key of the group.
  heading?: (group: string) => Printable;
  noun: string;
  echo: (picked: T[], offered: number) => Printable;
  initialValues?: T[];
  required?: boolean;
  selectableGroups?: boolean;
  maxItems?: number;
}

export interface PickerView<T extends string = string> {
  state: State;
  cursor: number;
  value: T[];
  error: string;
}

export interface Screen {
  columns: number;
  rows: number;
}

type Row = PickerOption & { group: string | true };

type Layout = Pick<
  GroupPickerConfig,
  "groups" | "heading" | "noun" | "selectableGroups" | "maxItems"
>;

// Clack's guide is "│  ". Group headers and the footer share it.
export const GUIDE_WIDTH = 3;
// The window never shrinks below Clack's own minimum.
export const MIN_WINDOW = 5;
const MIN_LABEL_WIDTH = 8;

const flatten = ({ groups, heading = (group) => group }: Layout): Row[] => {
  const rows: Row[] = [];
  for (const [group, options] of Object.entries(groups)) {
    rows.push({ value: group, label: heading(group), group: true });
    for (const option of options) rows.push(Object.assign({ group }, option));
  }
  return rows;
};

const MARKER = p.unicodeOr("❯", ">");

export const rowMarker = (active: boolean): SafeText =>
  safe`${active ? cyan(MARKER) : pad("", widthOf(MARKER))} `;

export const checkbox = (selected: boolean): SafeText =>
  selected ? green(p.S_CHECKBOX_SELECTED) : dim(p.S_CHECKBOX_INACTIVE);

interface RowContext {
  config: Layout;
  view: PickerView;
  width: number;
}

const isSelected = (rows: Row[], row: Row, value: string[]): boolean => {
  if (row.group !== true) return value.includes(row.value);
  const items = rows.filter((other) => other.group === row.value);
  return items.length > 0 && items.every((item) => value.includes(item.value));
};

const rowPrefix = (rows: Row[], index: number, { config, view }: RowContext): Printable => {
  const row = rows[index]!;
  const selectable = config.selectableGroups !== false;
  const marker = rowMarker(index === view.cursor);
  const box = safe`${checkbox(isSelected(rows, row, view.value))} `;
  if (row.group === true) return selectable ? safe`${marker}${box}` : "";
  if (!selectable) return safe`${marker}${box}`;
  const last = rows[index + 1]?.group !== row.group;
  return safe`${marker}${dim(`${last ? p.S_BAR_END : p.S_BAR} `)}${box}`;
};

// A group line keeps both ends: the source's last directory and its revision range.
const fitText = (prefix: Printable, row: Row, width: number): SafeText => {
  const position = row.group === true ? "middle" : "end";
  const hint = row.hint ? safe` ${dim(safe`(${row.hint})`)}` : "";
  const kept = safe`${row.detail ?? ""}${hint}`;
  const room = width - widthOf(prefix) - widthOf(kept);
  const label = room >= MIN_LABEL_WIDTH ? truncate(row.label, room, { position }) : row.label;
  return truncate(safe`${prefix}${label}${kept}`, width, { position });
};

const renderRow = (rows: Row[], index: number, context: RowContext): SafeText => {
  const row = rows[index]!;
  const fitted = fitText(rowPrefix(rows, index, context), row, context.width);
  return index === context.view.cursor || row.group === true ? fitted : dim(fitted);
};

export const windowOf = (
  count: number,
  cursor: number,
  size: number,
): { start: number; end: number } => {
  if (count <= size) return { start: 0, end: count };
  const visible = size - 2;
  const start = Math.min(Math.max(cursor - Math.floor(visible / 2), 0), count - visible);
  return { start, end: start + visible };
};

export const hiddenLine = (count: number, arrow: string, noun: string): SafeText[] =>
  count === 0 ? [] : [dim(`${arrow} ${plural(count, `more ${noun}`)}`)];

const optionCount = (rows: Row[]): number => rows.filter((row) => row.group !== true).length;

const renderOptions = (
  config: Layout,
  view: PickerView,
  { screen, reserved }: { screen: Screen; reserved: number },
): SafeText[] => {
  const rows = flatten(config);
  const size = Math.max(
    Math.min(config.maxItems ?? Number.POSITIVE_INFINITY, screen.rows - reserved),
    MIN_WINDOW,
  );
  const { start, end } = windowOf(rows.length, view.cursor, size);
  const width = screen.columns - GUIDE_WIDTH;
  const shown = rows
    .slice(start, end)
    .map((_, offset) => renderRow(rows, start + offset, { config, view, width }));
  return [
    ...hiddenLine(optionCount(rows.slice(0, start)), "↑", config.noun),
    ...shown,
    ...hiddenLine(optionCount(rows.slice(end)), "↓", config.noun),
  ];
};

const offeredCount = (config: Layout): number =>
  Object.values(config.groups).reduce((sum, options) => sum + options.length, 0);

export const renderPicker = <T extends string>(
  config: GroupPickerConfig<T>,
  view: PickerView<T>,
  screen: Screen,
): string => {
  const guide = dim(p.S_BAR).painted;
  const header = `${guide}\n${p.symbol(view.state)}  ${render(config.message)}\n`;
  if (view.state === "submit") {
    const echo = wrapInGutter(
      render(config.echo(view.value, offeredCount(config))),
      screen.columns - GUIDE_WIDTH,
    );
    return `${header}${guide}  ${dim(recolored(echo)).painted.split("\n").join(`\n${guide}  `)}`;
  }
  if (view.state === "cancel") return `${header}${guide}`;

  const failed = view.state === "error";
  const bar = (failed ? orange : cyan)(p.S_BAR).painted;
  const footer = failed
    ? render(view.error)
        .split("\n")
        .map((line, i) =>
          i === 0 ? safe`${orange(p.S_BAR_END)}  ${orange(line)}`.painted : `   ${line}`,
        )
    : [
        ...wrapInGutter(p.MULTISELECT_INSTRUCTIONS.join(" • "), screen.columns - GUIDE_WIDTH)
          .split("\n")
          .map((line) => `${bar}  ${line}`),
        cyan(p.S_BAR_END).painted,
      ];
  const reserved = header.split("\n").length + footer.length;
  const options = renderOptions(config, view, { screen, reserved });
  return `${header}${options.map((line) => `${bar}  ${line.painted}`).join("\n")}\n${footer.join("\n")}\n`;
};

const REQUIRED = "Select at least one. Press space to select, enter to submit.";

export const groupPicker = async <T extends string>(
  config: GroupPickerConfig<T>,
): Promise<T[] | typeof CANCEL_SYMBOL> =>
  (await new GroupMultiSelectPrompt<PickerOption<T>>({
    options: config.groups,
    initialValues: config.initialValues ?? [],
    required: config.required ?? false,
    selectableGroups: config.selectableGroups ?? true,
    validate: (value) =>
      config.required && (value === undefined || value.length === 0) ? REQUIRED : undefined,
    render() {
      const output = process.stdout;
      return renderPicker(
        config,
        {
          state: this.state,
          cursor: this.cursor,
          value: this.value ?? [],
          error: this.error,
        },
        { columns: getColumns(output), rows: getRows(output) },
      );
    },
  }).prompt()) ?? [];
