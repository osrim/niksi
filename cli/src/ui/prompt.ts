import * as p from "@clack/prompts";
import { CRITICAL_EXIT } from "../core/scan/index.ts";
import { logError, logInfo } from "./report.ts";
import { closingText, log, withGutter } from "./log.ts";

export const isInteractive = (): boolean => Boolean(process.stdin.isTTY && process.stdout.isTTY);

let frameOpen = false;
const heldNotes: string[] = [];

export const intro = (title: string): void => {
  p.intro(title);
  frameOpen = true;
  for (const message of heldNotes.splice(0)) logInfo(message);
};

export const outro = (message: string): void => {
  frameOpen = false;
  p.outro(closingText(message));
};

// Checks run before the frame opens, so their notes wait for `intro`.
export const noteInFrame = (message: string): void => {
  if (frameOpen) logInfo(message);
  else heldNotes.push(message);
};

export const unwrap = <T>(value: T | typeof p.CANCEL_SYMBOL): T => {
  if (p.isCancel(value)) {
    frameOpen = false;
    p.cancel("Cancelled.");
    process.exit(130);
  }
  return value as T;
};

export const markFailed = (): void => {
  process.exitCode = process.exitCode === CRITICAL_EXIT ? CRITICAL_EXIT : 1;
};

export const exitWithError = (message: string, exitCode: number): never => {
  if (frameOpen) {
    logError(message);
    frameOpen = false;
    p.cancel("Stopped.");
  } else {
    process.stderr.write(`${[...heldNotes.splice(0), message].join("\n")}\n`);
  }
  process.exit(exitCode);
};

export const fail = (message: string): never => exitWithError(message, 1);

export const failNoTTY = (question: string, remedy: string): never =>
  exitWithError(
    `${question}, and there is no terminal to ask.\n${remedy}`,
    process.exitCode === CRITICAL_EXIT ? CRITICAL_EXIT : 2,
  );

export const requireTTY = (question: string, remedy: string): void => {
  if (!isInteractive()) failNoTTY(question, remedy);
};

type Spinner = Pick<p.SpinnerResult, "start" | "stop" | "error" | "clear">;

const noop = (): void => undefined;

// Clack marks a failed spinner with its warning glyph, so a failure is logged as an error instead.
const terminalSpinner = (): Spinner => {
  const spinner = p.spinner();
  return {
    start: spinner.start,
    stop: (message = "") => spinner.stop(withGutter(message)),
    error: (message = "") => {
      spinner.clear();
      log.error(message);
    },
    clear: spinner.clear,
  };
};

// Clack's spinner hides and shows the cursor even when stdout is piped.
const lineSpinner = (): Spinner => ({
  start: noop,
  stop: (message = "") => log.step(message),
  error: (message = "") => log.error(message),
  clear: noop,
});

export const createSpinner = (): Spinner =>
  process.stdout.isTTY ? terminalSpinner() : lineSpinner();

export const withSpinner = async <T>(
  message: string,
  work: () => Promise<T>,
  done: (result: T) => string | null,
): Promise<T> => {
  const spinner = createSpinner();
  spinner.start(message);
  try {
    const result = await work();
    const line = done(result);
    if (line === null) spinner.clear();
    else spinner.stop(line);
    return result;
  } catch (e) {
    spinner.error(`${message}: failed`);
    throw e;
  }
};
