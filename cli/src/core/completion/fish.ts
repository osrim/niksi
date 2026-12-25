import {
  offeredNames,
  SHELLS,
  type CompletionCommand,
  type CompletionFlag,
  type CompletionSpec,
} from "./spec.ts";
import { SKILLS_HELPER } from "./skills.ts";

const quote = (text: string): string => `'${text.replaceAll(/[\\']/gu, (char) => `\\${char}`)}'`;

const VALUES: Record<CompletionFlag["value"], (agents: string[]) => string> = {
  none: () => "",
  agent: (agents) => ` -x -a ${quote(agents.join(" "))}`,
  directory: () => " -r -F",
  file: () => " -r -F",
  text: () => " -x",
};

const flagLine = (condition: string, flag: CompletionFlag, agents: string[]): string => {
  const short = flag.short ? ` -s ${flag.short}` : "";
  return `complete -c nik -n ${quote(condition)}${short} -l ${flag.long}${VALUES[flag.value](agents)} -d ${quote(flag.description)}`;
};

const commandNames = (spec: CompletionSpec): string[] =>
  spec.commands.flatMap((command) =>
    offeredNames(command).map((name) => `-a ${name} -d ${quote(command.description)}`),
  );

const POSITIONALS: Record<
  CompletionCommand["positional"],
  (name: string, spec: CompletionSpec) => string[]
> = {
  skills: (name) => [`-a '(__nik_skills ${name})'`],
  shells: () => [`-a ${quote(SHELLS.join(" "))}`],
  commands: (_, spec) => commandNames(spec),
  files: () => ["-F"],
  none: () => [],
};

const TAKES_ONE = new Set<CompletionCommand["positional"]>(["shells", "commands"]);

const commandLines = (command: CompletionCommand, spec: CompletionSpec): string[] => {
  const condition = `__nik_using ${[command.name, ...command.aliases].join(" ")}`;
  const argumentCondition = TAKES_ONE.has(command.positional)
    ? `${condition}; and __nik_needs_argument`
    : condition;
  return [
    ...command.flags.map((flag) => flagLine(condition, flag, spec.agents)),
    ...POSITIONALS[command.positional](command.name, spec).map(
      (positional) => `complete -c nik -n ${quote(argumentCondition)} ${positional}`,
    ),
  ];
};

export const fishScript = (
  spec: CompletionSpec,
): string => `# fish completion for nik. Save it as nik.fish in ~/.config/fish/completions, or load it with: nik completion fish | source

function __nik_tokens
    commandline -xpc 2>/dev/null; or commandline -opc
end

function __nik_command
    for token in (__nik_tokens)[2..-1]
        if not string match -q -- '-*' $token
            echo $token
            return
        end
    end
end

function __nik_needs_command
    set -l command (__nik_command)
    test -z "$command"
end

function __nik_using
    set -l command (__nik_command)
    contains -- "$command" $argv
end

function __nik_needs_argument
    set -l words (string match -v -- '-*' (__nik_tokens)[2..-1])
    test (count $words) -eq 1
end

function __nik_skills
    set -l words
    set -l found
    for token in (__nik_tokens)[2..-1]
        if test -z "$found"; and not string match -q -- '-*' $token
            set found 1
        else
            set -a words $token
        end
    end
    command nik ${SKILLS_HELPER} $argv[1] $words 2>/dev/null
end

complete -c nik -f
${spec.rootFlags.map((flag) => flagLine("__nik_needs_command", flag, spec.agents)).join("\n")}
${commandNames(spec)
  .map((names) => `complete -c nik -n __nik_needs_command ${names}`)
  .join("\n")}
${spec.commands.flatMap((command) => commandLines(command, spec)).join("\n")}
`;
