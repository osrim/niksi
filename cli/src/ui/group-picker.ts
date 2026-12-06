import {
  type CANCEL_SYMBOL,
  GroupMultiSelectPrompt,
  getColumns,
  getRows,
  type State,
} from "@clack/core";
import * as p from "@clack/prompts";
import cliTruncate from "cli-truncate";
import { wrapInGutter } from "./log.ts";
import { cyan, dim, green, orange } from "./style.ts";

export interface PickerOption<T extends string = string> {
  value: T;
  label: string;
  // Text after the label that stays whole when the row is cut to the screen width.
  detail?: string;
  hint?: string;
}

export interface GroupPickerConfig<T extends string = string> {
  message: string;
  groups: Record<string, PickerOption<T>[]>;
  noun: string;
  echo: (picked: T[], offered: number) => string;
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

interface Screen {
  columns: number;
  rows: number;
}

type Row = PickerOption & { group: string | true };

type Layout = Pick<GroupPickerConfig, "groups" | "noun" | "selectableGroups" | "maxItems">;

// Clack's guide is "│  ". Group headers and the footer share it.
const GUIDE_WIDTH = 3;
// The window never shrinks below Clack's own minimum.
const MIN_WINDOW = 5;
const MIN_LABEL_WIDTH = 8;

const flatten = (groups: Record<string, PickerOption[]>): Row[] => {
  const rows: Row[] = [];
  for (const [group, options] of Object.entries(groups)) {
    rows.push({ value: group, label: group, group: true });
    for (const option of options) rows.push(Object.assign({ group }, option));
  }
  return rows;
};

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

const checkbox = (selected: boolean, active: boolean): string => {
  if (selected) return green(p.S_CHECKBOX_SELECTED);
  return active ? cyan(p.S_CHECKBOX_ACTIVE) : dim(p.S_CHECKBOX_INACTIVE);
};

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

const rowPrefix = (rows: Row[], index: number, { config, view }: RowContext): string => {
  const row = rows[index]!;
  const selectable = config.selectableGroups !== false;
  const box = `${checkbox(isSelected(rows, row, view.value), index === view.cursor)} `;
  if (row.group === true) return selectable ? box : "";
  if (!selectable) return `  ${box}`;
  const last = rows[index + 1]?.group !== row.group;
  return `${dim(`${last ? p.S_BAR_END : p.S_BAR} `)}${box}`;
};

// A group line keeps both ends: the source's last directory and its revision range.
const fitText = (prefix: string, row: Row, width: number): string => {
  const position = row.group === true ? "middle" : "end";
  const kept = `${row.detail ?? ""}${row.hint ? ` ${dim(`(${row.hint})`)}` : ""}`;
  const room = width - Bun.stringWidth(prefix) - Bun.stringWidth(kept);
  const label = room >= MIN_LABEL_WIDTH ? cliTruncate(row.label, room, { position }) : row.label;
  return cliTruncate(`${prefix}${label}${kept}`, width, { position });
};

const renderRow = (rows: Row[], index: number, context: RowContext): string => {
  const row = rows[index]!;
  const fitted = fitText(rowPrefix(rows, index, context), row, context.width);
  return index === context.view.cursor || row.group === true ? fitted : dim(fitted);
};

const windowOf = (rows: Row[], cursor: number, size: number): { start: number; end: number } => {
  if (rows.length <= size) return { start: 0, end: rows.length };
  const visible = size - 2;
  const start = Math.min(Math.max(cursor - Math.floor(visible / 2), 0), rows.length - visible);
  return { start, end: start + visible };
};

const hiddenLine = (rows: Row[], arrow: string, noun: string): string[] => {
  const count = rows.filter((row) => row.group !== true).length;
  return count === 0 ? [] : [dim(`${arrow} ${plural(count, noun)}`)];
};

const renderOptions = (
  config: Layout,
  view: PickerView,
  { screen, reserved }: { screen: Screen; reserved: number },
): string[] => {
  const rows = flatten(config.groups);
  const size = Math.max(
    Math.min(config.maxItems ?? Number.POSITIVE_INFINITY, screen.rows - reserved),
    MIN_WINDOW,
  );
  const { start, end } = windowOf(rows, view.cursor, size);
  const width = screen.columns - GUIDE_WIDTH;
  const shown = rows
    .slice(start, end)
    .map((_, offset) => renderRow(rows, start + offset, { config, view, width }));
  return [
    ...hiddenLine(rows.slice(0, start), "↑", `more ${config.noun}`),
    ...shown,
    ...hiddenLine(rows.slice(end), "↓", `more ${config.noun}`),
  ];
};

const offeredCount = (config: Layout): number =>
  Object.values(config.groups).reduce((sum, options) => sum + options.length, 0);

export const renderPicker = <T extends string>(
  config: GroupPickerConfig<T>,
  view: PickerView<T>,
  screen: Screen,
): string => {
  const header = `${dim(p.S_BAR)}\n${p.symbol(view.state)}  ${config.message}\n`;
  if (view.state === "submit") {
    const echo = wrapInGutter(
      config.echo(view.value, offeredCount(config)),
      screen.columns - GUIDE_WIDTH,
    );
    return `${header}${dim(p.S_BAR)}  ${dim(echo)
      .split("\n")
      .join(`\n${dim(p.S_BAR)}  `)}`;
  }
  if (view.state === "cancel") return `${header}${dim(p.S_BAR)}`;

  const failed = view.state === "error";
  const bar = failed ? orange(p.S_BAR) : cyan(p.S_BAR);
  const footer = failed
    ? view.error
        .split("\n")
        .map((line, i) => (i === 0 ? `${orange(p.S_BAR_END)}  ${orange(line)}` : `   ${line}`))
    : [
        ...wrapInGutter(p.MULTISELECT_INSTRUCTIONS.join(" • "), screen.columns - GUIDE_WIDTH)
          .split("\n")
          .map((line) => `${bar}  ${line}`),
        cyan(p.S_BAR_END),
      ];
  const reserved = header.split("\n").length + footer.length;
  const options = renderOptions(config, view, { screen, reserved });
  return `${header}${options.map((line) => `${bar}  ${line}`).join("\n")}\n${footer.join("\n")}\n`;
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
