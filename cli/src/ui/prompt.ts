import { block, isAccessible } from "@clack/core";
import * as p from "@clack/prompts";
import { CRITICAL_EXIT } from "../core/scan/index.ts";
import { logError, logInfo } from "./report.ts";
import { closingText, log, withGutter } from "./log.ts";
import { dim, green, magenta, red } from "./style.ts";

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
const clackSpinner = (): Spinner => {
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

const frames = p.unicode ? ["◒", "◐", "◓", "◑"] : ["•", "o", "O", "0"];
const ERASE_DOWN = "\u001B[J";

const terminalSpinner = (): Spinner => {
  const { stdout } = process;
  let unblock: (() => void) | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let returnToSpinner: string | undefined;

  const clear = (): void => {
    if (!unblock) return;
    clearInterval(timer);
    process.off("exit", clear);
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    if (returnToSpinner !== undefined) stdout.write(returnToSpinner + ERASE_DOWN);
    unblock();
    unblock = undefined;
    returnToSpinner = undefined;
  };

  const cancel = (): void => {
    clear();
    stdout.write(`${red(p.S_STEP_CANCEL)}  ${p.settings.messages.cancel}\n`);
  };

  return {
    start: (message = "") => {
      unblock = block();
      process.once("exit", clear);
      process.once("SIGINT", cancel);
      process.once("SIGTERM", cancel);
      if (p.settings.withGuide) stdout.write(`${dim(p.S_BAR)}\n`);
      const label = withGutter(message);
      const rowsBelow = label.split("\n").length - 1;
      const moveToSpinner = rowsBelow > 0 ? `\u001B[${rowsBelow}A\r` : "\r";
      let frame = 0;
      timer = setInterval(
        () => {
          const glyph = magenta(frames[frame]!);
          // Save and restore the cursor so readline still sees it at the end of the label.
          stdout.write(
            returnToSpinner ? `\u001B7${returnToSpinner}${glyph}\u001B8` : `${glyph}  ${label}`,
          );
          returnToSpinner = moveToSpinner;
          frame = (frame + 1) % frames.length;
        },
        p.unicode ? 80 : 120,
      );
    },
    stop: (message = "") => {
      if (!unblock) return;
      clear();
      stdout.write(`${green(p.S_STEP_SUBMIT)}  ${withGutter(message)}\n`);
    },
    error: (message = "") => {
      clear();
      log.error(message);
    },
    clear,
  };
};

// Clack's spinner hides and shows the cursor even when stdout is piped.
const lineSpinner = (): Spinner => ({
  start: noop,
  stop: (message = "") => log.step(message),
  error: (message = "") => log.error(message),
  clear: noop,
});

export const createSpinner = (): Spinner => {
  if (!process.stdout.isTTY) return lineSpinner();
  return p.isCI() || isAccessible() ? clackSpinner() : terminalSpinner();
};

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
