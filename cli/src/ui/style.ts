import { Ansis } from "ansis";
import cliTruncate from "cli-truncate";
import { createSupportsColor } from "supports-color";
import { codeOf } from "../core/scan/invisible.ts";
export { tildify } from "../core/paths.ts";

// supports-color handles piped output and TERM=dumb. NO_COLOR needs an explicit check.
const colorLevel = (): 0 | 1 | 2 | 3 => {
  if (process.env.NO_COLOR) return 0;
  const support = createSupportsColor(process.stdout, { sniffFlags: false });
  return support ? support.level : 0;
};

const ansi = new Ansis(colorLevel());

export const colorOn = ansi.level > 0;

const CONTROL = /(?![\t\n])[\p{Cc}\p{Cf}]/gu;
const LINE_CONTROL = /[\p{Cc}\p{Cf}]/gu;
const SGR_SEQUENCE = new RegExp(`${"\\u001B"}\\[[\\d;]*m`, "gu");

const marker = (char: string): string => {
  const code = char.codePointAt(0)!;
  return code < 0x20 || code === 0x7f
    ? `^${String.fromCharCode(code ^ 0x40)}`
    : `<${codeOf(code)}>`;
};

// For multiline text such as file bodies and diffs: tabs and newlines stay.
export const escapeControl = (text: string): string => text.replace(CONTROL, marker);

// For a single value such as a name or a path: tabs and newlines show as ^I and ^J.
export const escapeLine = (text: string): string => text.replace(LINE_CONTROL, marker);

export const holdsControl = (text: string): boolean => escapeLine(text) !== text;

// The private field keeps an object of the same shape from passing for one.
class SafeText {
  readonly #painted: string;

  constructor(painted: string) {
    this.#painted = painted;
  }

  get painted(): string {
    return this.#painted;
  }

  trimEnd(): SafeText {
    return new SafeText(this.#painted.trimEnd());
  }

  toString(): string {
    return this.#painted.replace(SGR_SEQUENCE, "");
  }
}

export type { SafeText };

// What every output function takes. Only this module makes SafeText, so a string is always escaped.
export type Printable = string | number | SafeText;

const inLine = (value: Printable): string =>
  value instanceof SafeText ? value.painted : escapeLine(String(value));

// The characters to write for a whole message. In a plain string, tabs and newlines stay.
export const render = (message: Printable): string =>
  message instanceof SafeText ? message.painted : escapeControl(String(message));

// safe`${skillName(name)}: removed from ${path}`: each plain value stays on one row.
export const safe = (parts: TemplateStringsArray, ...values: Printable[]): SafeText =>
  new SafeText(parts.reduce((text, part, index) => `${text}${inLine(values[index - 1]!)}${part}`));

// Text that may span lines, such as an error message or a diff: tabs and newlines stay.
export const block = (text: Printable): SafeText => new SafeText(render(text));

export const joinText = (items: Printable[], separator = ", "): SafeText =>
  new SafeText(items.map(inLine).join(render(separator)));

// Text that a program colored after it was escaped: color codes stay, everything else is escaped.
export const recolored = (text: string): SafeText => {
  const codes = text.match(SGR_SEQUENCE) ?? [];
  const parts = text.split(SGR_SEQUENCE).map(escapeControl);
  return new SafeText(parts.map((part, index) => part + (codes[index] ?? "")).join(""));
};

export type Paint = (text: Printable) => SafeText;

const paint =
  (apply: (text: string) => string): Paint =>
  (text) =>
    new SafeText(apply(inLine(text)));

export const orange = paint(ansi.fg(208));
export const softOrange = paint(ansi.fg(215));
export const red = paint(ansi.red);
export const green = paint(ansi.green);
export const blue = paint(ansi.blue);
export const cyan = paint(ansi.cyan);
export const magenta = paint(ansi.magenta);
export const bold = paint(ansi.bold);
export const dim = paint(ansi.dim);

export const skillName: Paint = cyan;

// Paints the first line of a message and leaves its remedy lines plain.
export const headline =
  (color: Paint) =>
  (message: Printable): SafeText => {
    const [first = "", ...rest] = render(message).split("\n");
    const head = color(new SafeText(first));
    return new SafeText([head.painted, ...rest].join("\n"));
  };

const stripSgr = (chunk: unknown): unknown => {
  if (typeof chunk === "string") return chunk.replace(SGR_SEQUENCE, "");
  if (chunk instanceof Uint8Array) {
    return Buffer.from(Buffer.from(chunk).toString("latin1").replace(SGR_SEQUENCE, ""), "latin1");
  }
  return chunk;
};

let enforced = false;

// Clack ignores this color policy. Filter only SGR sequences at the stream boundary.
export const enforceColorPolicy = (): void => {
  if (ansi.level > 0 || enforced) return;
  enforced = true;
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    stream.write = ((chunk: unknown, ...rest: unknown[]) =>
      (write as (...a: unknown[]) => boolean)(stripSgr(chunk), ...rest)) as typeof stream.write;
  }
};

interface PipeStream {
  _handle?: { setBlocking?: (blocking: boolean) => void };
}

// `process.exit` drops what a pipe has not taken yet, so a slow reader would lose the end of a long
// output. A terminal takes every write at once. `yargs` and `npm` block their pipes the same way.
export const waitForReaders = (): void => {
  for (const stream of [process.stdout, process.stderr]) {
    // oxlint-disable-next-line no-underscore-dangle -- Node and Bun name the handle so.
    if (!stream.isTTY) (stream as PipeStream)._handle?.setBlocking?.(true);
  }
};

// For a message outside the frame.
export const printError = (message: Printable): void => {
  console.error(render(message));
};

export const widthOf = (value: Printable): number => Bun.stringWidth(inLine(value));

export const pad = (value: Printable, width: number): SafeText =>
  new SafeText(inLine(value) + " ".repeat(Math.max(0, width - widthOf(value))));

export const truncate = (
  value: Printable,
  columns: number,
  {
    position = "end",
    preferTruncationOnSpace = false,
  }: { position?: "middle" | "end"; preferTruncationOnSpace?: boolean } = {},
): SafeText =>
  new SafeText(cliTruncate(inLine(value), columns, { position, preferTruncationOnSpace }));

export const oneLine = (text: string | undefined): string | undefined =>
  text?.replace(/\s+/gu, " ").trim() || undefined;

const GUTTER = 3;

// The width a framed line can use: the terminal (80 when piped) less the gutter.
export const frameWidth = (): number => Math.max(40, (process.stdout.columns || 80) - GUTTER);

interface Row {
  text: string;
  width: number;
  empty: boolean;
}

// Items wrap at commas, and continuation rows indent under the head.
export const wrapItems = (
  head: Printable,
  items: Printable[],
  columns = frameWidth(),
): SafeText => {
  const indent = "  ";
  const rows: Row[] = [{ text: inLine(head), width: widthOf(head), empty: false }];
  for (const [index, value] of items.entries()) {
    const item = inLine(value) + (index < items.length - 1 ? "," : "");
    const wide = Bun.stringWidth(item);
    let row = rows.at(-1)!;
    if (!row.empty && row.width + 1 + wide > columns) {
      row = { text: indent, width: indent.length, empty: true };
      rows.push(row);
    }
    row.text += `${row.empty ? "" : " "}${item}`;
    row.width += (row.empty ? 0 : 1) + wide;
    row.empty = false;
  }
  return new SafeText(rows.map((row) => row.text).join("\n"));
};
