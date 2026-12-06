import * as p from "@clack/prompts";
import { wrapAnsi } from "fast-wrap-ansi";
import { dim } from "./style.ts";

// Clack draws "│  " before every line inside the frame.
const GUTTER_WIDTH = 3;
const HANGING_INDENT = "  ";

type Output = NodeJS.WritableStream & { isTTY?: boolean; columns?: number };
type LogOptions = Parameters<typeof p.log.info>[1];

// Piped output keeps whole lines, so a log reader can still match them.
export const frameWidth = (output: Output = process.stdout): number | undefined =>
  output.isTTY && output.columns ? output.columns - GUTTER_WIDTH : undefined;

const wrapLine = (line: string, width: number): string[] => {
  if (Bun.stringWidth(line) <= width) return [line];
  const indent = /^ */u.exec(line)![0];
  const hanging = indent + HANGING_INDENT;
  const body = wrapAnsi(line.slice(indent.length), Math.max(width - hanging.length, 1), {
    hard: true,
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
export const withGutter = (text: string, output: Output = process.stdout): string =>
  wrapInGutter(text, frameWidth(output))
    .split("\n")
    .join(`\n${dim(p.S_BAR)}  `);

// For the closing line: the frame has ended, so continuation lines sit under the text with no bar.
export const closingText = (text: string, output: Output = process.stdout): string =>
  wrapInGutter(text, frameWidth(output))
    .split("\n")
    .join(`\n${" ".repeat(GUTTER_WIDTH)}`);

const wrapped =
  (write: (message: string, options?: LogOptions) => void) =>
  (message: string | string[], options?: LogOptions): void => {
    const text = Array.isArray(message) ? message.join("\n") : message;
    write(wrapInGutter(text, frameWidth(options?.output ?? process.stdout)), options);
  };

export const log = {
  message: wrapped((message, options) => p.log.message(message, options)),
  info: wrapped((message, options) => p.log.info(message, options)),
  success: wrapped((message, options) => p.log.success(message, options)),
  step: wrapped((message, options) => p.log.step(message, options)),
  warn: wrapped((message, options) => p.log.warn(message, options)),
  error: wrapped((message, options) => p.log.error(message, options)),
};
