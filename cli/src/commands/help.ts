import type { CommandHelp } from "../ui/help.ts";

export const help: CommandHelp = {
  description:
    "Show the command list, or the usage, flags, and examples of one command. It prints the same text as `--help`.",
  examples: ["$ nik help", "$ nik help add"],
};
