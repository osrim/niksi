import { constants } from "node:os";
import { emitKeypressEvents, type Key } from "node:readline";
import { ReadStream } from "node:tty";
import { isAccessible } from "@clack/core";
import * as p from "@clack/prompts";
import { noTerminalExitCode, type RunReport } from "../core/run-report.ts";
import { endJson, writesJson } from "./json-output.ts";
import { logError, logInfo } from "./report.ts";
import { closingText, log, withGutter } from "./log.ts";
import { searchPicker, type Choice, type SearchPickerConfig } from "./search-picker.ts";
import { dim, green, magenta, red, render, safe, type Printable } from "./style.ts";

export const isInteractive = (): boolean =>
  !writesJson() && Boolean(process.stdin.isTTY && process.stdout.isTTY);

let frameOpen = false;
const heldNotes: Printable[] = [];

export const intro = (title: Printable): void => {
  p.intro(render(title));
  frameOpen = true;
  for (const message of heldNotes.splice(0)) logInfo(message);
};

export const outro = (message: Printable): void => {
  frameOpen = false;
  p.outro(closingText(message));
};

// Checks run before the frame opens, so their notes wait for `intro`.
export const noteInFrame = (message: Printable): void => {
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

// `error` is what the JSON says, when a line printed before the message holds part of the reason.
export const exitWithError = (
  message: Printable,
  exitCode: number,
  error: Printable = message,
): never => {
  if (frameOpen) {
    logError(message);
    frameOpen = false;
    p.cancel("Stopped.");
  } else {
    process.stderr.write(`${[...heldNotes.splice(0), message].map(render).join("\n")}\n`);
  }
  endJson(error);
  process.exit(exitCode);
};

export const fail = (message: Printable, error?: Printable): never =>
  exitWithError(message, 1, error);

// A command that can block a skill before it asks passes its run report.
export const requireTTY = (question: string, remedy: string, report?: RunReport): void => {
  if (isInteractive()) return;
  const why = writesJson() ? "--json never asks" : "there is no terminal to ask";
  exitWithError(`${question}, and ${why}.\n${remedy}`, noTerminalExitCode(report));
};

interface Confirmation {
  message: Printable;
  initialValue: boolean;
}

export const askConfirm = async ({ message, initialValue }: Confirmation): Promise<boolean> =>
  unwrap(await p.confirm({ message: render(message), initialValue }));

const clackOptions = <T extends string>(choices: Choice<T>[]): p.Option<T>[] =>
  choices.map(
    ({ label, hint, ...rest }) =>
      ({
        ...rest,
        label: safe`${label}`.painted,
        ...(hint === undefined ? {} : { hint: safe`${hint}`.painted }),
      }) as p.Option<T>,
  );

interface Question<T extends string> {
  message: Printable;
  options: Choice<T>[];
}

export const askSelect = async <T extends string>({
  message,
  options,
  initialValue,
}: Question<T> & { initialValue: T }): Promise<T> =>
  unwrap(
    await p.select<T>({ message: render(message), options: clackOptions(options), initialValue }),
  );

export const askMultiselect = async <T extends string>(
  question: SearchPickerConfig<T>,
): Promise<T[]> => unwrap(await searchPicker(question));

interface Spinner {
  start: (message?: Printable) => void;
  stop: (message?: Printable) => void;
  error: (message?: Printable) => void;
  clear: () => void;
}

const noop = (): void => undefined;

// Clack marks a failed spinner with its warning glyph, so a failure is logged as an error instead.
const clackSpinner = (): Spinner => {
  const spinner = p.spinner();
  return {
    start: (message = "") => spinner.start(render(message)),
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
const SAVE_CURSOR = "\u001B7";
const RESTORE_CURSOR = "\u001B8";
const HIDE_CURSOR = "\u001B[?25l";
const SHOW_CURSOR = "\u001B[?25h";

const listenForCancel = (cancel: () => void): (() => void) => {
  const { stdin } = process;
  if (!(stdin instanceof ReadStream) || !stdin.isTTY) return noop;
  const { isRaw, readableFlowing } = stdin;
  const onKey = (_text: string | undefined, key: Key): void => {
    if (key.name === "escape" || key.sequence === "\u0003") cancel();
  };
  emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  stdin.on("keypress", onKey);
  stdin.resume();
  return () => {
    stdin.off("keypress", onKey);
    stdin.setRawMode(isRaw);
    if (!readableFlowing) stdin.pause();
  };
};

const terminalSpinner = (): Spinner => {
  const { stdout } = process;
  let restoreInput: (() => void) | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let returnToSpinner: string | undefined;

  const clear = (): void => {
    if (!restoreInput) return;
    clearInterval(timer);
    process.off("exit", clear);
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    if (returnToSpinner !== undefined) stdout.write(returnToSpinner + ERASE_DOWN);
    stdout.write(SHOW_CURSOR);
    restoreInput();
    restoreInput = undefined;
    returnToSpinner = undefined;
  };

  const cancel = (signal: "SIGINT" | "SIGTERM"): never => {
    clear();
    stdout.write(`${red(p.S_STEP_CANCEL).painted}  ${p.settings.messages.cancel}\n`);
    process.exit(128 + constants.signals[signal]);
  };

  return {
    start: (message = "") => {
      restoreInput = listenForCancel(() => cancel("SIGINT"));
      process.once("exit", clear);
      process.once("SIGINT", cancel);
      process.once("SIGTERM", cancel);
      stdout.write(HIDE_CURSOR);
      if (p.settings.withGuide) stdout.write(`${dim(p.S_BAR).painted}\n`);
      const label = withGutter(message);
      const rowsBelow = label.split("\n").length - 1;
      const moveToSpinner = rowsBelow > 0 ? `\u001B[${rowsBelow}A\r` : "\r";
      let frame = 0;
      timer = setInterval(
        () => {
          const glyph = magenta(frames[frame]!).painted;
          stdout.write(
            returnToSpinner === undefined
              ? `${glyph}  ${label}`
              : `${SAVE_CURSOR}${returnToSpinner}${glyph}${RESTORE_CURSOR}`,
          );
          returnToSpinner = moveToSpinner;
          frame = (frame + 1) % frames.length;
        },
        p.unicode ? 80 : 120,
      );
    },
    stop: (message = "") => {
      if (!restoreInput) return;
      clear();
      stdout.write(`${green(p.S_STEP_SUBMIT).painted}  ${withGutter(message)}\n`);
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
  if (writesJson() || !process.stdout.isTTY) return lineSpinner();
  return p.isCI() || isAccessible() ? clackSpinner() : terminalSpinner();
};

export const withSpinner = async <T>(
  message: Printable,
  work: () => Promise<T>,
  done: (result: T) => Printable | null,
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
    spinner.error(safe`${message}: failed`);
    throw e;
  }
};
