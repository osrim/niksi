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

type Paint = (text: string) => string;

const ansi = new Ansis(colorLevel());

export const colorOn = ansi.level > 0;

export const orange: Paint = ansi.fg(208);

export const softOrange: Paint = ansi.fg(215);
export const red: Paint = ansi.red;
export const green: Paint = ansi.green;
export const blue: Paint = ansi.blue;
export const cyan: Paint = ansi.cyan;
export const bold: Paint = ansi.bold;
export const dim: Paint = ansi.dim;

const CONTROL = /(?![\t\n])[\p{Cc}\p{Cf}]/gu;
const LINE_CONTROL = /[\p{Cc}\p{Cf}]/gu;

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

export const shellWord = (word: string): string =>
  /^[\w./:@%+=-]+$/u.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

export const skillName: Paint = (text) => ansi.cyan(escapeLine(text));

export const unstruck: Paint = (text) => `${ansi.strikethrough.close}${text}`;

const SGR_SEQUENCE = new RegExp(`${"\\u001B"}\\[[\\d;]*m`, "gu");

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

export const pad = (text: string, width: number): string =>
  text + " ".repeat(Math.max(0, width - Bun.stringWidth(text)));

export const summarize = (text: string | undefined, width = 60): string | undefined =>
  text === undefined || text === ""
    ? undefined
    : cliTruncate(escapeLine(text.replace(/\s+/gu, " ").trim()), width, {
        preferTruncationOnSpace: true,
      });

const GUTTER = 3;

// The width a framed line can use: the terminal (80 when piped) less the gutter.
export const frameWidth = (): number => Math.max(40, (process.stdout.columns || 80) - GUTTER);

interface Row {
  text: string;
  width: number;
  empty: boolean;
}

// Items, already painted, wrap at commas, and continuation rows indent under the head.
export const wrapItems = (head: string, items: string[], columns = frameWidth()): string => {
  const indent = "  ";
  const rows: Row[] = [{ text: head, width: Bun.stringWidth(head), empty: false }];
  for (const [index, painted] of items.entries()) {
    const item = painted + (index < items.length - 1 ? "," : "");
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
  return rows.map((row) => row.text).join("\n");
};
