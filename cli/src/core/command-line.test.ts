import { expect, test } from "bun:test";
import { cac, type CAC } from "cac";
import { parseWords } from "./command-line.ts";

const COMMANDS = ["remove", "rm", "add", "list", "help"];

const fixtureCli = (): CAC => {
  const cli = cac("nik");
  cli
    .command("remove [...skills]", "Remove skills")
    .alias("rm")
    .option("-g, --global", "Use global scope")
    .option("-y, --yes", "Confirm");
  cli
    .command("add <coordinate> [...skills]", "Add skills")
    .option("-g, --global", "Use global scope")
    .option("-y, --yes", "Confirm")
    .option("--agent <id>", "Agents")
    .option("--min-release-age <days>", "Days");
  cli.command("list", "Show skills").option("--json", "Write JSON");
  cli.command("help [command]", "Show help");
  cli.help();
  cli.showHelpOnExit = false;
  return cli;
};

const read = (...words: string[]) => {
  const cli = fixtureCli();
  const typed = parseWords(cli, words);
  const { "--": _, ...options } = cli.options;
  return { typed, command: cli.matchedCommand?.name, args: cli.args, options };
};

test("flags mean the same before the command, after it, and after the names", () => {
  const names = ["false", "true", "0", "007", "no", "-", ...COMMANDS];
  const flagSets = [
    ["-g"],
    ["--global", "-y"],
    ["-gy"],
    ["--agent", "claude", "-g"],
    ["-g", "--min-release-age", "3"],
  ];
  for (const command of ["remove", "rm", "add"]) {
    for (const flags of flagSets) {
      for (const name of names) {
        const words = [name, "deploy"];
        const expected = read(command, ...words, ...flags);
        expect(expected.args).toEqual(words);
        expect(expected.options.global).toBe(true);
        expect(read(...flags, command, ...words)).toEqual({ ...expected, typed: command });
        expect(read(command, ...flags, ...words)).toEqual({ ...expected, typed: command });
      }
    }
  }
});

test("a flag that needs a value takes the next word, and no other flag does", () => {
  expect(read("--agent", "remove", "add", "x")).toMatchObject({
    command: "add",
    args: ["x"],
    options: { agent: "remove" },
  });
  expect(read("add", "x", "--agent", "-g")).toMatchObject({
    args: ["x"],
    options: { global: true },
  });
  expect(read("--json", "true", "list")).toMatchObject({ typed: "true", command: undefined });
});

test("a boolean flag takes true or false after an equals sign, and refuses the rest", () => {
  expect(read("--json=true", "list").options.json).toBe(true);
  expect(read("remove", "-g=false", "x").options.global).toBe(false);
  expect(() => read("remove", "--global=maybe", "x")).toThrow("Unexpected flag value: maybe");
});

test("words after the terminator are names, never flags or the command", () => {
  expect(read("remove", "-g", "--", "-y", "false")).toMatchObject({
    args: ["-y", "false"],
    options: { global: true },
  });
  expect(read("-g", "--", "remove")).toMatchObject({ typed: undefined, command: undefined });
});
