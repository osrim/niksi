import * as p from "@clack/prompts";
import { wrapAnsi } from "fast-wrap-ansi";
import { dim, render, type Printable } from "./style.ts";

// Clack draws "│  " before every line inside the frame.
const GUTTER_WIDTH = 3;
const HANGING_INDENT = "  ";

type Output = NodeJS.WritableStream & { isTTY?: boolean; columns?: number };
type LogOptions = Pick<NonNullable<Parameters<typeof p.log.info>[1]>, "output">;

// Piped output keeps whole lines, so a log reader can still match them.
export const frameWidth = (output: Output = process.stdout): number | undefined =>
  output.isTTY && output.columns ? output.columns - GUTTER_WIDTH : undefined;

// The link below a finding. The terminal wraps a longer one without a frame bar inside, so it can
// still be opened and copied.
const RULE_LINK = /^ *Learn more: github\.com\/osrim\/niksi\/blob\/\S+$/u;

const wrapLine = (line: string, width: number): string[] => {
  if (Bun.stringWidth(line) <= width) return [line];
  const indent = /^ */u.exec(line)![0];
  const hanging = indent + HANGING_INDENT;
  const body = wrapAnsi(line.slice(indent.length), Math.max(width - hanging.length, 1), {
    hard: !RULE_LINK.test(Bun.stripANSI(line)),
  });
  const [first = "", ...rest] = body.split("\n");
  return [indent + first, ...rest.map((part) => hanging + part)];
};

export const wrapInGutter = (text: string, width: number | undefined): string =>
  width === undefined
    ? text
    : text
        .split("\n")
        .flatMap((line) => wrapLine(line, width))
        .join("\n");

// For Clack calls that draw only the first line's symbol, such as a spinner's final line.
export const withGutter = (text: Printable, output: Output = process.stdout): string =>
  wrapInGutter(render(text), frameWidth(output))
    .split("\n")
    .join(`\n${dim(p.S_BAR).painted}  `);

// For the closing line: the frame has ended, so continuation lines sit under the text with no bar.
export const closingText = (text: Printable, output: Output = process.stdout): string =>
  wrapInGutter(render(text), frameWidth(output))
    .split("\n")
    .join(`\n${" ".repeat(GUTTER_WIDTH)}`);

const wrapped =
  (write: (message: string, options?: LogOptions) => void) =>
  (message: Printable | Printable[], options?: LogOptions): void => {
    const text = Array.isArray(message) ? message.map(render).join("\n") : render(message);
    const output = options?.output ?? process.stdout;
    write(wrapInGutter(text, frameWidth(output)), { output });
  };

export const log = {
  message: wrapped((message, options) => p.log.message(message, options)),
  info: wrapped((message, options) => p.log.info(message, options)),
  success: wrapped((message, options) => p.log.success(message, options)),
  step: wrapped((message, options) => p.log.step(message, options)),
  warn: wrapped((message, options) => p.log.warn(message, options)),
  error: wrapped((message, options) => p.log.error(message, options)),
};

// For rows that the caller cut to the width. A longer word stays in one piece, so it can be copied.
export const logRows = (rows: Printable[]): void => p.log.message(rows.map(render));

export const note = (message: Printable, title: Printable): void =>
  p.note(render(message), render(title));
