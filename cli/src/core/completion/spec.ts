import type { CAC, Command } from "cac";
import { AGENT_IDS, AGENTS } from "../install/agents.ts";
import { usageError } from "../usage.ts";
import { completesRecordedSkills } from "./skills.ts";

export const SHELLS = ["bash", "zsh", "fish"] as const;

export type Shell = (typeof SHELLS)[number];

export interface CompletionFlag {
  short?: string;
  long: string;
  value: "none" | "agent" | "directory" | "file" | "text";
  description: string;
}

export interface CompletionCommand {
  name: string;
  aliases: string[];
  description: string;
  flags: CompletionFlag[];
  positional: "skills" | "shells" | "commands" | "files" | "none";
}

export interface CompletionSpec {
  commands: CompletionCommand[];
  rootFlags: CompletionFlag[];
  agents: string[];
}

export const parseShell = (value: string): Shell => {
  const shell = SHELLS.find((name) => name === value);
  if (!shell) throw usageError(`Unknown shell: ${value}\nShells: ${SHELLS.join(", ")}`);
  return shell;
};

const PLACEHOLDER_VALUES: Record<string, CompletionFlag["value"]> = {
  directory: "directory",
  file: "file",
  coordinate: "file",
};

const flagValue = (long: string, placeholder: string | undefined): CompletionFlag["value"] => {
  if (placeholder === undefined) return "none";
  if (long === "agent") return "agent";
  return PLACEHOLDER_VALUES[placeholder] ?? "text";
};

const toFlag = (option: { rawName: string; description: string }): CompletionFlag => {
  const [names = "", placeholder] = option.rawName.split(/\s+[<[]/u);
  const tokens = names.split(",").map((token) => token.trim());
  const short = tokens.find((token) => /^-[^-]/u.test(token))?.slice(1);
  const long = tokens.find((token) => token.startsWith("--"))!.slice(2);
  return {
    ...(short === undefined ? {} : { short }),
    long,
    value: flagValue(long, placeholder?.replace(/[>\]]$/u, "")),
    description: option.description,
  };
};

const ARG_KINDS: Record<string, CompletionCommand["positional"]> = {
  skills: "skills",
  shell: "shells",
  command: "commands",
};

const positionalOf = (command: Command): CompletionCommand["positional"] => {
  const first = command.args[0]?.value;
  if (first === undefined) return "none";
  if (first === "skills" && !completesRecordedSkills(command.name)) return "none";
  return ARG_KINDS[first] ?? "files";
};

// Offering `i` or `ls` would stop `i<Tab>` and `l<Tab>` from completing to the full name.
export const offeredNames = (command: CompletionCommand): string[] => [
  command.name,
  ...command.aliases.filter((alias) => alias.length > 2),
];

const toCommand = (command: Command, helpFlags: CompletionFlag[]): CompletionCommand => {
  return {
    name: command.name,
    aliases: command.aliasNames,
    description: command.description,
    flags: [...command.options.map(toFlag), ...helpFlags],
    positional: positionalOf(command),
  };
};

export const completionSpec = (cli: CAC): CompletionSpec => {
  const rootFlags = cli.globalCommand.options.map(toFlag);
  const helpFlags = rootFlags.filter((flag) => flag.long === "help");
  return {
    commands: cli.commands.map((command) => toCommand(command, helpFlags)),
    rootFlags,
    agents: [...new Set([...AGENT_IDS, ...AGENTS.map((agent) => agent.name)])],
  };
};
