import { LockfileError } from "../core/install/lockfile.ts";
import { tildify } from "../core/paths.ts";
import { nearest } from "../core/suggest.ts";
import { RetypeError, USAGE_ERROR, type UsageError } from "../core/usage.ts";
import { retypeMessage, skillOptionMessage } from "./add-hint.ts";
import { block, safe, type SafeText } from "./style.ts";

export interface ErrorContext {
  command: string | undefined;
  options: readonly { rawName: string }[];
  // The words after `nik`, as typed.
  words: readonly string[];
}

export interface ErrorReport {
  message: string;
  exitCode: number;
}

const ENTRY_REMEDY = "Fix the entry by hand, or delete it and add the skill again.";
const FILE_REMEDY = "Fix the file by hand, or restore it from version control.";

const helpHint = (command: string | undefined): string =>
  `See \`nik${command ? ` ${command}` : ""} --help\`.`;

export const lockfileProblem = (
  { file, entry, problem }: LockfileError,
  shownFile = file,
): SafeText => safe`${shownFile}: ${entry === undefined ? "" : `${entry}: `}${block(problem)}`;

const lockfileMessage = (error: LockfileError): string => {
  const remedy = error.entry === undefined ? FILE_REMEDY : ENTRY_REMEDY;
  return String(safe`${lockfileProblem(error, tildify(error.file))}\n${remedy}`);
};

const UNKNOWN_OPTION = /^Unknown option `(--[^`]+)`$/u;

const suggestOption = (message: string, options: ErrorContext["options"]): string | undefined => {
  const typo = UNKNOWN_OPTION.exec(message)?.[1];
  if (typo === undefined) return undefined;
  const long = options.flatMap(({ rawName }) => rawName.match(/(?<=--)[\w-]+/gu) ?? []);
  const guess = nearest(typo.slice(2), long);
  return guess === undefined ? undefined : `--${guess}`;
};

const cacMessage = (message: string, context: ErrorContext): string => {
  const { command, options } = context;
  const skillOption = /^Unknown option `(--skill|-s)`$/u.exec(message)?.[1];
  if (command === "add" && skillOption) return skillOptionMessage(skillOption, context.words);
  const guess = suggestOption(message, options);
  const hint = helpHint(command);
  return `${message}\n${guess ? `Did you mean \`${guess}\`? ${hint}` : hint}`;
};

export const describeError = (error: unknown, context: ErrorContext): ErrorReport => {
  if (error instanceof LockfileError) return { message: lockfileMessage(error), exitCode: 1 };
  if (!(error instanceof Error)) return { message: `Error: ${String(error)}`, exitCode: 1 };
  if (error.name === "CACError")
    return { message: cacMessage(error.message, context), exitCode: 2 };
  if (error.name === USAGE_ERROR) {
    const remedy = (error as UsageError).remedy ?? helpHint(context.command);
    return { message: `${error.message}\n${remedy}`, exitCode: 2 };
  }
  if (error instanceof RetypeError) {
    return { message: retypeMessage(error, context.words), exitCode: 1 };
  }
  return { message: `Error: ${error.message}`, exitCode: 1 };
};
