import type { RetypeError } from "../core/usage.ts";

const REPOSITORY = /^\w[\w-]*\/(?!\.+$)[\w.-]+$/u;
// The address that skill pages print. Any other URL can hold a secret or name another source.
const GITHUB_ADDRESS = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+?)(?:\.git|(?<!\.git)\/)?$/u;
const SKILL = /^(?!\.+$)[\w.][\w.-]*$/u;
const KEPT_FLAGS = new Set(["-g", "-p", "-y", "--yes"]);

// Flags of `npx skills` that have another name in nik.
const FOREIGN_FLAGS = new Map([
  ["-a", "For one agent, use --agent, such as --agent claude."],
  ["-l", "To list the skills of a repository, use --list."],
]);

interface Typed {
  source: string;
  skills: string[];
  flags: string[];
}

// The words of `nik add` when they are one source, --skill with one name each, and flags that mean
// the same in the printed command. Undefined for every other line, which gets no command to paste.
const readPlain = (words: readonly string[]): Typed | undefined => {
  const typed = words.toSpliced(words.indexOf("add"), 1);
  const sources: string[] = [];
  const skills: string[] = [];
  const flags: string[] = [];
  for (let at = 0; at < typed.length; at++) {
    const word = typed[at]!;
    if (KEPT_FLAGS.has(word)) flags.push(word);
    else if (word === "--skill" || word === "-s") skills.push(typed[++at] ?? "");
    else if (word.startsWith("--skill=")) skills.push(word.slice("--skill=".length));
    else if (word.startsWith("-")) return undefined;
    else sources.push(word);
  }
  const [source] = sources;
  if (source === undefined || sources.length > 1) return undefined;
  if (flags.includes("-g") && flags.includes("-p")) return undefined;
  return { source, skills, flags };
};

const commandFor = (source: string, skills: string[], flags: string[]): string | undefined => {
  const repository = GITHUB_ADDRESS.exec(source)?.[1] ?? source;
  return REPOSITORY.test(repository) && skills.every((skill) => SKILL.test(skill))
    ? ["\n  nik add", repository, ...skills, ...flags].join(" ")
    : undefined;
};

const formFor = (words: readonly string[]): string =>
  [
    "\n  nik add owner/repo <skill>",
    ...words.flatMap((word) => FOREIGN_FLAGS.get(word) ?? []),
  ].join("\n");

// For `--skill` and `-s`, which `npx skills` takes and nik does not.
export const skillOptionMessage = (option: string, words: readonly string[]): string => {
  const start = `nik has no \`${option}\`.`;
  const { source = "", skills = [], flags = [] } = readPlain(words) ?? {};
  if (skills.length === 1 && skills[0] === "*") {
    const command = commandFor(source, [], ["--all", ...flags]);
    if (command !== undefined) return `${start} Use \`--all\` for every skill:${command}`;
  }
  const noun = skills.length > 1 ? "skills" : "skill";
  const command = commandFor(source, skills, flags) ?? formFor(words);
  return `${start} Name the ${noun} after the repository:${command}`;
};

export const retypeMessage = (
  { message, retyped }: RetypeError,
  words: readonly string[],
): string => {
  const typed = readPlain(words);
  const command = typed && commandFor(retyped.repository, retyped.skills, typed.flags);
  return `${message}${command ?? formFor(words)}`;
};
