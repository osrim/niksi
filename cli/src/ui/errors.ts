import { LockfileConflictError, LockfileError } from "../core/install/lockfile.ts";
import { tildify } from "../core/paths.ts";
import { nearest } from "../core/suggest.ts";
import { USAGE_ERROR, type UsageError } from "../core/usage.ts";
import { block, safe, type SafeText } from "./style.ts";

export interface ErrorContext {
  command: string | undefined;
  options: string[];
}

export interface ErrorReport {
  message: string;
  exitCode: number;
}

const ENTRY_REMEDY = "Fix the entry by hand, or delete it and add the skill again.";
const FILE_REMEDY = "Fix the file by hand, or restore it from version control.";
const CONFLICT_REMEDY =
  "Keep each skill from both sides once, as a complete entry. Remove the marker lines, then run `nik install`.";

const helpHint = (command: string | undefined): string =>
  `See \`nik${command ? ` ${command}` : ""} --help\`.`;

export const lockfileProblem = (
  { file, entry, problem }: LockfileError,
  shownFile = file,
): SafeText => safe`${shownFile}: ${entry === undefined ? "" : `${entry}: `}${block(problem)}`;

const lockfileRemedy = (error: LockfileError): string => {
  if (error instanceof LockfileConflictError) return CONFLICT_REMEDY;
  return error.entry === undefined ? FILE_REMEDY : ENTRY_REMEDY;
};

const lockfileMessage = (error: LockfileError): string =>
  String(safe`${lockfileProblem(error, tildify(error.file))}\n${lockfileRemedy(error)}`);

const UNKNOWN_OPTION = /^Unknown option `(--[^`]+)`$/u;

const suggestOption = (message: string, options: string[]): string | undefined => {
  const typo = UNKNOWN_OPTION.exec(message)?.[1];
  if (typo === undefined) return undefined;
  const long = options.filter((option) => option.startsWith("--"));
  const guess = nearest(
    typo.slice(2),
    long.map((option) => option.slice(2)),
  );
  return guess === undefined ? undefined : `--${guess}`;
};

const cacMessage = (message: string, { command, options }: ErrorContext): string => {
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
  return { message: `Error: ${error.message}`, exitCode: 1 };
};
