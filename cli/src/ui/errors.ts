import { LockfileError } from "../core/install/lockfile.ts";
import { tildify } from "../core/paths.ts";
import { nikCommand, shellWord } from "../core/shell-word.ts";
import { nearest } from "../core/suggest.ts";
import { RetypeError, USAGE_ERROR, type UsageError } from "../core/usage.ts";
import { block, safe, type SafeText } from "./style.ts";

interface KnownOption {
  rawName: string;
  name: string;
  names: readonly string[];
}

export interface ErrorContext {
  command: string | undefined;
  options: readonly KnownOption[];
  // The source and the names, then the values of the options, as `parseWords` leaves them.
  args: readonly string[];
  values: Readonly<Record<string, unknown>>;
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

const suggestOption = (message: string, options: readonly KnownOption[]): string | undefined => {
  const typo = UNKNOWN_OPTION.exec(message)?.[1];
  if (typo === undefined) return undefined;
  const long = options.flatMap(({ rawName }) => rawName.match(/(?<=--)[\w-]+/gu) ?? []);
  const guess = nearest(typo.slice(2), long);
  return guess === undefined ? undefined : `--${guess}`;
};

const typedFlags = ({ options, values }: ErrorContext): string[] =>
  options.flatMap(({ rawName, name }) => {
    const value = values[name];
    if (value === undefined || value === false) return [];
    const [flag = rawName] = rawName.split(/[ ,]/u, 1);
    if (value === true) return [flag];
    return [value].flat().map((one) => `${flag} ${shellWord(String(one))}`);
  });

const addCommand = (coordinate: string, names: string[], context: ErrorContext): string => {
  // --list takes no names.
  const shown = context.values["list"] === true ? [] : names;
  return nikCommand(`add ${shellWord(coordinate)}`, shown, typedFlags(context));
};

// A word that names a skill to `npx skills` and is never a source: a source has a `/`, `.`, or `~`.
const SKILL_WORD = /^(?:[\w-]+|\*)$/u;

// How `npx skills` names a skill. Undefined when nik has no command that does what was typed: there,
// -a names an agent.
const skillOptionMessage = (message: string, context: ErrorContext): string | undefined => {
  const typed = /^Unknown option `(--skill|-s)`$/u.exec(message)?.[1];
  const { command, options, args, values } = context;
  const coordinate = args.find((arg) => !SKILL_WORD.test(arg));
  if (typed === undefined || command !== "add" || coordinate === undefined) return undefined;
  const { skill = [], s = [], all, list, ...others } = values;
  const known = new Set(["--", ...options.flatMap((option) => option.names)]);
  if (all || list || Object.keys(others).some((name) => !known.has(name))) return undefined;
  // The value of an option that nik does not know is one of `args`, unless it follows a `=`.
  const joined = [skill, s].flat().filter((value) => value !== true);
  const names = [...joined.map(String), ...args.filter((arg) => arg !== coordinate)];
  if (names.length === 0) return undefined;
  const start = `nik has no \`${typed}\`.`;
  if (names.includes("*")) {
    const every = nikCommand(`add ${shellWord(coordinate)}`, [], ["--all", ...typedFlags(context)]);
    return `${start} Use \`--all\` for every skill:\n  ${every}`;
  }
  const noun = names.length === 1 ? "skill" : "skills";
  return `${start} Name the ${noun} after the repository:\n  ${addCommand(coordinate, names, context)}`;
};

const cacMessage = (message: string, context: ErrorContext): string => {
  const { command, options } = context;
  const skillOption = skillOptionMessage(message, context);
  if (skillOption !== undefined) return skillOption;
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
    const { coordinate, names } = error.retyped;
    const command = addCommand(coordinate, [...names, ...context.args.slice(1)], context);
    return { message: `${error.message}\n  ${command}`, exitCode: 1 };
  }
  return { message: `Error: ${error.message}`, exitCode: 1 };
};
