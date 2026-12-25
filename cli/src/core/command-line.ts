import type { CAC, Command } from "cac";
import { usageError } from "./usage.ts";

type Option = Command["options"][number];

interface CommandLine {
  command: string | undefined;
  operands: string[];
  flags: string[];
}

const optionNamed = (cli: CAC, flag: string): Option | undefined => {
  const name = flag
    .replace(/^-+/u, "")
    .replaceAll(/-(?<letter>[a-z])/gu, (_, letter: string) => letter.toUpperCase());
  return [cli.globalCommand, ...cli.commands]
    .flatMap((command) => command.options)
    .find((option) => option.names.includes(name));
};

const takesValue = (cli: CAC, flag: string): boolean => optionNamed(cli, flag)?.required === true;

const noValue = (flag: string): Error =>
  usageError(`${flag} takes no value.`, "To leave it off, leave out the whole flag.");

const checkFlag = (cli: CAC, word: string): void => {
  // cac reads any `--no-<name>` as that option switched off, and no option has such a form.
  if (/^-+no-/u.test(word)) throw usageError(`Unknown option \`${word}\``);
  const equals = word.indexOf("=");
  if (equals === -1) return;
  const flag = word.slice(0, equals);
  const names = /^--[^-]/u.test(flag) ? [flag] : flag.replace(/^-+/u, "").split("");
  if (names.some((name) => optionNamed(cli, name)?.isBoolean)) throw noValue(flag);
};

const isFlag = (word: string): boolean => word.startsWith("-") && word !== "-";

const splitWords = (cli: CAC, words: string[]): CommandLine => {
  const end = words.includes("--") ? words.indexOf("--") : words.length;
  const typed = words.slice(0, end);
  const plain: string[] = [];
  const flags: string[] = [];
  for (let at = 0; at < typed.length; at++) {
    const word = typed[at]!;
    if (!isFlag(word)) {
      plain.push(word);
      continue;
    }
    checkFlag(cli, word);
    flags.push(word);
    const next = typed[at + 1];
    if (next === undefined || next.startsWith("-") || !takesValue(cli, word)) continue;
    flags.push(next);
    at++;
  }
  const [command, ...operands] = plain;
  return { command, operands: [...operands, ...words.slice(end + 1)], flags };
};

const checkBooleans = (cli: CAC): void => {
  const declared = [cli.globalCommand, ...cli.commands].flatMap((command) => command.options);
  for (const { isBoolean, names, rawName } of declared) {
    if (!isBoolean) continue;
    for (const name of names) {
      const value: unknown = cli.options[name];
      if (value === undefined) continue;
      // A repeated flag arrives as a list.
      if (![value].flat().every((item) => item === true))
        throw noValue(rawName.match(/--[\w-]+/u)?.[0] ?? rawName);
      cli.options[name] = true;
    }
  }
};

// Returns the command as typed. cac gets the flags alone: it reads a `true` or `false` after a boolean
// flag as its value, so `remove -g false` would lose the skill named false and the global scope.
export const parseWords = (cli: CAC, words: string[]): string | undefined => {
  const { command, operands, flags } = splitWords(cli, words);
  cli.parse(["", "", ...(command === undefined ? [] : [command]), ...flags], { run: false });
  const matched = cli.matchedCommand;
  if (matched && (command === undefined || !matched.isMatched(command))) {
    cli.unsetMatchedCommand();
    throw usageError("No command to run.");
  }
  checkBooleans(cli);
  if (matched) cli.args = operands;
  return command;
};
