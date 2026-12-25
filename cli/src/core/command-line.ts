import type { CAC } from "cac";
import { usageError } from "./usage.ts";

interface CommandLine {
  command: string | undefined;
  operands: string[];
  flags: string[];
}

const takesValue = (cli: CAC, flag: string): boolean => {
  const name = flag
    .replace(/^-+/u, "")
    .replaceAll(/-(?<letter>[a-z])/gu, (_, letter: string) => letter.toUpperCase());
  return cli.commands.some((command) =>
    command.options.some((option) => option.required && option.names.includes(name)),
  );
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
    flags.push(word);
    const next = typed[at + 1];
    if (next === undefined || next.startsWith("-") || !takesValue(cli, word)) continue;
    flags.push(next);
    at++;
  }
  const [command, ...operands] = plain;
  return { command, operands: [...operands, ...words.slice(end + 1)], flags };
};

// Returns the command as typed. cac gets the flags alone: it reads a `true` or `false` after a boolean
// flag as its value, so `remove -g false` would lose the skill named false and the global scope.
export const parseWords = (cli: CAC, words: string[]): string | undefined => {
  const { command, operands, flags } = splitWords(cli, words);
  cli.parse(["", "", ...(command === undefined ? [] : [command]), ...flags], { run: false });
  if (!cli.matchedCommand) return command;
  const [stray] = cli.args;
  if (stray !== undefined) throw usageError(`Unexpected flag value: ${stray}`);
  cli.args = operands;
  return command;
};
