#!/usr/bin/env bun

import { cac, type CAC, type Command } from "cac";
import { commandFirst } from "./core/command-word.ts";
import { completeSkills, SKILLS_HELPER } from "./core/completion/skills.ts";
import { checkReleaseAgeArgs } from "./core/source/release-age.ts";
import { suggestCommands } from "./core/suggest.ts";
import { startUpdateCheck } from "./core/update-check.ts";
import { usageError } from "./core/usage.ts";
import type { ErrorContext } from "./ui/errors.ts";
import { applyCommandHelp, applyRootHelp, type CommandHelp } from "./ui/help.ts";
import { enforceColorPolicy, printError, safe } from "./ui/style.ts";
import pkg from "../package.json" with { type: "json" };

enforceColorPolicy();

const LOADERS = {
  add: () => import("./commands/add.ts"),
  adopt: () => import("./commands/adopt.ts"),
  install: () => import("./commands/install.ts"),
  update: () => import("./commands/update.ts"),
  remove: () => import("./commands/remove.ts"),
  list: () => import("./commands/list.ts"),
  audit: () => import("./commands/audit.ts"),
  disable: () => import("./commands/disable.ts"),
  enable: () => import("./commands/enable.ts"),
  prune: () => import("./commands/prune.ts"),
  completion: () => import("./commands/completion.ts"),
  help: () => import("./commands/help.ts"),
};

type CommandName = keyof typeof LOADERS;

const isCommandName = (name: string | undefined): name is CommandName =>
  name !== undefined && name in LOADERS;

let matchedHelp: CommandHelp | undefined;

const showHelp = async (cli: CAC, command: Command | undefined): Promise<void> => {
  if (isCommandName(command?.name)) matchedHelp = (await LOADERS[command.name]()).help;
  (command ?? cli.globalCommand).outputHelp();
};

const suggestionFor = (cli: CAC, typo: string, prefix: string): string => {
  const guesses = suggestCommands(typo, [
    ...cli.commands.map((command) => command.name),
    ...cli.commands.flatMap((command) => command.aliasNames),
  ]);
  if (guesses.length === 0) return "Run `nik --help` for the command list.";
  return `Did you mean ${guesses.map((guess) => `\`${prefix} ${guess}\``).join(" or ")}?`;
};

const takesValue =
  (cli: CAC) =>
  (flag: string): boolean => {
    const name = flag
      .replace(/^-+/u, "")
      .replaceAll(/-(?<letter>[a-z])/gu, (_, letter: string) => letter.toUpperCase());
    return cli.commands.some((command) =>
      command.options.some((option) => option.required && option.names.includes(name)),
    );
  };

const refuseUnknownCommand: (cli: CAC, name: string, prefix: string) => never = (
  cli,
  name,
  prefix,
) => {
  if (name === "search") {
    printError(
      "niksi has no search.\nIf you know the repository, run `nik add owner/repo` to pick from its skills.",
    );
    process.exit(2);
  }
  printError(safe`Unknown command: ${name}\n${suggestionFor(cli, name, prefix)}`);
  process.exit(2);
};

// cac keeps the words after `--` apart, and they are skill names too.
const operands = (skills: string[], options: { "--"?: string[] }): string[] => [
  ...skills,
  ...(options["--"] ?? []),
];

const buildCli = (): CAC => {
  const cli = cac("nik");
  cli
    .command("add <coordinate> [...skills]", "Add skills from Git or a local path")
    .option("-g, --global", "Use global scope")
    .option("-p, --project", "Use project scope")
    .option("-a, --all", "Select all skills")
    .option("-y, --yes", "Skip ordinary confirmations")
    .option("--dangerous-skip-critical-approval", "Skip approval for critical findings. Dangerous.")
    .option("--verbose", "List every file and every info finding of each skill")
    .option(
      "--agent <id>",
      "Agents to install to: universal, claude, opencode, kiro, cline, qwen. Agent names such as cursor or codex are accepted. Repeatable",
    )
    .option("--copy", "Copy directories instead of linking")
    .option(
      "--path <directory>",
      "With --copy, write below a project destination root. Do not combine --path with -g or --agent",
    )
    .option(
      "--min-release-age <days>",
      "Warn when the release is younger than this many days. Default 3, or minimumReleaseAge in niksi.json. 0 turns it off",
    )
    .action(async (coordinate, skills, options) =>
      (await LOADERS.add()).run(coordinate, operands(skills, options), options),
    );
  cli
    .command("adopt [...skills]", "Record skills already in agent skills directories")
    .option("-g, --global", "Use global scope")
    .option("-p, --project", "Use project scope")
    .option("-a, --all", "Select all unmanaged skills")
    .option("-y, --yes", "Skip ordinary confirmations")
    .option("--dangerous-skip-critical-approval", "Skip approval for critical findings. Dangerous.")
    .option("--verbose", "List every file and every info finding of each skill")
    .option("--source <coordinate>", "Match the skills against one source")
    .action(async (skills, options) =>
      (await LOADERS.adopt()).run(operands(skills, options), options),
    );
  cli
    .command("install", "Restore skills from niksi-lock.json")
    .alias("i")
    .option("-g, --global", "Use global scope")
    .option("-p, --project", "Use project scope")
    .option("-y, --yes", "Accept defaults and restore edits")
    .option("--frozen-lockfile", "Fail when there is no niksi-lock.json")
    .option(
      "--agent <id>",
      "Agents to install to: universal, claude, opencode, kiro, cline, qwen. Agent names such as cursor or codex are accepted. Repeatable",
    )
    .action(async (options) => (await LOADERS.install()).run(options));
  cli
    .command("update [...skills]", "Update skills from upstream")
    .alias("up")
    .alias("upgrade")
    .option("-g, --global", "Use global scope")
    .option("-p, --project", "Use project scope")
    .option("-a, --all", "Select all outdated skills")
    .option(
      "--source <coordinate>",
      "Select all outdated skills from one source. local selects every local source",
    )
    .option("-y, --yes", "Skip ordinary confirmations")
    .option("--dangerous-skip-critical-approval", "Skip approval for critical findings. Dangerous.")
    .option("--verbose", "List every file and every info finding of each changed skill")
    .option("--report <file>", "Write a Markdown review report of the run")
    .option(
      "--min-release-age <days>",
      "Skip releases younger than this many days unless named. Default 3, or minimumReleaseAge in niksi.json. 0 turns it off",
    )
    .option("--check", "Only show which skills have updates. Never ask, install, or record")
    .option("--json", "With --check, write JSON")
    .action(async (skills, options) =>
      (await LOADERS.update()).run(operands(skills, options), options),
    );
  cli
    .command("remove [...skills]", "Remove installed skills")
    .alias("rm")
    .alias("uninstall")
    .option("-g, --global", "Use global scope")
    .option("-p, --project", "Use project scope")
    .option("-a, --all", "Select all installed skills")
    .option("-y, --yes", "Confirm removal")
    .action(async (skills, options) =>
      (await LOADERS.remove()).run(operands(skills, options), options),
    );
  cli
    .command("list", "Show installed skills")
    .alias("ls")
    .option("-g, --global", "Use global scope")
    .option("-p, --project", "Use project scope")
    .option("--json", "Write JSON")
    .action(async (options) => (await LOADERS.list()).run(options));
  cli
    .command("audit", "Scan installed skills with the current rules")
    .option("-g, --global", "Use global scope")
    .option("-p, --project", "Use project scope")
    .option("--json", "Write JSON")
    .option("--verbose", "List every skill and every info finding")
    .action(async (options) => (await LOADERS.audit()).run(options));
  cli
    .command("disable [...skills]", "Disable installed skills and keep their lockfile entries")
    .option("-g, --global", "Use global scope")
    .option("-p, --project", "Use project scope")
    .option("-a, --all", "Select all enabled skills")
    .option("-y, --yes", "Confirm disabling")
    .action(async (skills, options) =>
      (await LOADERS.disable()).run(operands(skills, options), options),
    );
  cli
    .command("enable [...skills]", "Restore disabled skills from niksi-lock.json")
    .option("-g, --global", "Use global scope")
    .option("-p, --project", "Use project scope")
    .option("-a, --all", "Select all disabled skills")
    .option("-y, --yes", "Accept defaults")
    .option(
      "--agent <id>",
      "Agents to link to: universal, claude, opencode, kiro, cline, qwen. Agent names such as cursor or codex are accepted. Repeatable",
    )
    .action(async (skills, options) =>
      (await LOADERS.enable()).run(operands(skills, options), options),
    );
  cli
    .command("prune", "Delete unrecorded store entries")
    .option("-y, --yes", "Confirm deletion")
    .action(async (options) => (await LOADERS.prune()).run(options));
  cli
    .command("completion <shell>", "Print a shell completion script: bash, zsh, or fish")
    .action(async (shell) => (await LOADERS.completion()).run(shell, cli));
  cli
    .command("help [command]", "Show help for nik or one command")
    .action(async (typed: string | undefined, options) => {
      const [name, ...extra] = operands(typed === undefined ? [] : [typed], options);
      if (extra.length > 0) {
        throw usageError(`Unused args: ${extra.map((word) => `\`${word}\``).join(", ")}`);
      }
      const command = cli.commands.find((entry) => name !== undefined && entry.isMatched(name));
      if (name !== undefined && !command) refuseUnknownCommand(cli, name, "nik help");
      await showHelp(cli, command);
    });

  cli.help((sections) => {
    if (matchedHelp) applyCommandHelp(sections, matchedHelp);
    else applyRootHelp(sections, cli.commands);
  });
  cli.version(pkg.version);
  cli.showHelpOnExit = false;
  cli.showVersionOnExit = false;
  return cli;
};

const errorContext = (cli: CAC | undefined): ErrorContext => {
  const command = cli?.matchedCommand;
  const options = [...(command?.options ?? []), ...(cli?.globalCommand.options ?? [])];
  return {
    command: command?.name || undefined,
    options: options.flatMap((option) => option.rawName.match(/--[\w-]+/gu) ?? []),
  };
};

const printNotice = async (notice: Promise<string | null>): Promise<void> => {
  const message = await notice;
  if (message && !process.exitCode) printError(message);
};

let cli: CAC | undefined;
try {
  let argv = process.argv;
  if (argv[2] === SKILLS_HELPER) {
    const [command = "", ...words] = argv.slice(3);
    for (const name of await completeSkills(command, words)) console.log(name);
    process.exit(0);
  }
  if (argv[2] === "__scan-source" && argv[3] !== undefined) {
    await (await import("./commands/scan-source.ts")).run(argv[3]);
    process.exit(0);
  }
  checkReleaseAgeArgs(argv);
  cli = buildCli();
  argv = [...argv.slice(0, 2), ...commandFirst(argv.slice(2), takesValue(cli))];
  cli.parse(argv, { run: false });
  const notice = startUpdateCheck(
    pkg.version,
    Boolean(cli.options.json) || cli.matchedCommand?.name === "audit",
  );

  if (cli.options.version) {
    console.info(`nik/${pkg.version} ${process.platform}-${process.arch} bun-v${Bun.version}`);
    await printNotice(notice);
    process.exit(0);
  }

  if (cli.options.help) {
    await showHelp(cli, cli.matchedCommand);
    if (!matchedHelp) await printNotice(notice);
    process.exit(0);
  }

  if (!cli.matchedCommand) {
    const typo = argv.length > 2 && !argv[2]!.startsWith("-") ? argv[2]! : null;
    if (typo === null) {
      cli.globalCommand.checkUnknownOptions();
      cli.outputHelp();
      await printNotice(notice);
      process.exit(0);
    }
    refuseUnknownCommand(cli, typo, "nik");
  }

  if (cli.matchedCommand.name === "install" && cli.args.length > 0) {
    printError(
      safe`nik install takes no arguments.\nTo add ${cli.args[0]!}, run \`nik add ${cli.args.join(" ")}\`.`,
    );
    process.exit(2);
  }
  const { name } = cli.matchedCommand;
  if ((name === "prune" || name === "audit") && cli.args.length > 0) {
    printError(`nik ${name} takes no arguments.\nSee \`nik ${name} --help\`.`);
    process.exit(2);
  }

  await cli.runMatchedCommand();
  if (!matchedHelp) await printNotice(notice);
} catch (e) {
  const [{ describeError }, { exitWithError }] = await Promise.all([
    import("./ui/errors.ts"),
    import("./ui/prompt.ts"),
  ]);
  const { message, exitCode } = describeError(e, errorContext(cli));
  exitWithError(message, exitCode);
}
