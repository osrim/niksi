import { agentNamed } from "../core/install/agents.ts";
import { nikCommand, shellWord } from "../core/shell-word.ts";
import { isValidSkillName } from "../core/skill/name.ts";
import { CredentialsError, parseCoordinate, retypeFor } from "../core/source/coordinate.ts";
import type { RetypeError } from "../core/usage.ts";
import { checkAddFlags } from "./destination.ts";
import { holdsControl } from "./style.ts";

export interface KnownOption {
  rawName: string;
  name: string;
  isBoolean?: boolean;
}

export interface TypedAdd {
  // The words after `nik`, as typed.
  words: readonly string[];
  // The source as `parseWords` read it.
  source: string | undefined;
  options: readonly KnownOption[];
}

interface Reading {
  source: string;
  names: string[];
  skills: string[];
  agents: string[];
  flags: Map<KnownOption, string | true>;
}

const FORM =
  "\n  nik add owner/repo <skill>\nRun `nik add owner/repo --list` to see the skill names.";

const formsOf = ({ rawName }: KnownOption): string[] =>
  rawName.split(/[ ,]+/u).filter((form) => form.startsWith("-"));

const isValue = (word: string | undefined): word is string => !!word && !word.startsWith("-");

// Reads the words as `npx skills` does (src/commands/args.ts there): --skill and --agent take every
// word up to the next option, or the one word after `=`. The other options are nik's. Undefined when
// a word can belong to more than one of them.
const readWords = ({ words, options }: TypedAdd): Reading | undefined => {
  const plain: string[] = [];
  const skills: string[] = [];
  const agents: string[] = [];
  const lists = new Map([
    ["-s", skills],
    ["--skill", skills],
    ["-a", agents],
    ["--agent", agents],
  ]);
  const flags: Reading["flags"] = new Map();
  let open = plain;
  let ended = false;
  const command = words.indexOf("add");
  const typed = words.filter((_, at) => at !== command);

  for (let at = 0; at < typed.length; at++) {
    const word = typed[at]!;
    if (ended || !word.startsWith("-") || word === "-") {
      open.push(word);
      continue;
    }
    open = plain;
    if (word === "--") {
      ended = true;
      continue;
    }
    const equals = word.indexOf("=");
    const flag = equals === -1 ? word : word.slice(0, equals);
    const joined = equals === -1 ? undefined : word.slice(equals + 1);
    if (joined === "") return undefined;
    const list = lists.get(flag);
    if (list !== undefined) {
      if (joined !== undefined) list.push(joined);
      else if (isValue(typed[at + 1])) open = list;
      else return undefined;
      continue;
    }
    const letters = flag.startsWith("--")
      ? [flag]
      : flag
          .slice(1)
          .split("")
          .map((one) => `-${one}`);
    for (const form of letters) {
      const option = options.find((known) => formsOf(known).includes(form));
      // --all also selects every agent there.
      if (option === undefined || option.name === "all" || lists.has(form)) return undefined;
      if (option.isBoolean) {
        if (joined !== undefined) return undefined;
        flags.set(option, true);
        continue;
      }
      const value = joined ?? typed[++at];
      if (value === undefined || (joined === undefined && !isValue(value))) return undefined;
      if (letters.length > 1 || flags.has(option)) return undefined;
      flags.set(option, value);
    }
  }
  const [source, ...names] = plain;
  // Another word here is a source to `npx skills` and a name to nik, and a bare name is no source.
  if (source === undefined || !names.every(isValidSkillName)) return undefined;
  return { source, names, skills, agents, flags };
};

// A skill path. `npx skills` also takes display names and globs, which select nothing in nik.
const isSkillPath = (name: string): boolean =>
  name.includes("/") && !/[*?[\]{}()!|:@\\]/u.test(name);

const flagWords = (flags: Reading["flags"]): string[] =>
  [...flags].map(([option, value]) => {
    const [form = option.rawName] = formsOf(option);
    if (value === true) return form;
    return `${form}${value.startsWith("-") ? "=" : " "}${shellWord(value)}`;
  });

const isAccepted = (flags: Reading["flags"], agents: string[]): boolean => {
  const values = Object.fromEntries([...flags].map(([option, value]) => [option.name, value]));
  try {
    checkAddFlags({ ...values, ...(agents.length > 0 ? { agent: agents } : {}) });
    return true;
  } catch {
    return false;
  }
};

interface Wanted {
  coordinate: string;
  names: string[];
  every?: boolean;
}

const commandFor = ({ coordinate, names, every }: Wanted, reading: Reading): string | undefined => {
  const agents = reading.agents.flatMap((typed) => typed.split(",")).map(agentNamed);
  if (!agents.every((agent) => agent !== undefined)) return undefined;
  const { flags } = reading;
  if (!isAccepted(flags, agents)) return undefined;
  const lists = [...flags.keys()].some((option) => option.name === "list");
  if (lists && (every || names.length > 0)) return undefined;
  // A query can hold a token, and so can a URL in any other place.
  const values = [...flags.values()].filter((value) => value !== true);
  if (coordinate.includes("?") || values.some((value) => value.includes("://"))) return undefined;
  const command = nikCommand(
    `add ${shellWord(coordinate)}`,
    [...new Set(names)],
    [
      ...(every ? ["--all"] : []),
      ...flagWords(flags),
      ...[...new Set(agents)].map((agent) => `--agent ${shellWord(agent)}`),
    ],
  );
  return holdsControl(command) ? undefined : command;
};

// What nik calls the source, or undefined when it reads the words in another way than `npx skills`.
const sourceFor = (typed: string): Wanted | undefined => {
  if (isValidSkillName(typed)) return undefined;
  const page = retypeFor(typed);
  if (page !== undefined) return page.retyped;
  const { repo, skill } = parseCoordinate(typed);
  // A GitHub owner has no dot, so this is another host without its https://.
  if (skill !== undefined || /^https:\/\/github\.com\/[^/]*\./u.test(repo)) return undefined;
  return { coordinate: typed.trim(), names: [] };
};

const skillHint = (start: string, typed: TypedAdd): string | undefined => {
  const reading = readWords(typed);
  const source = reading && sourceFor(reading.source);
  if (!source) return undefined;
  const { coordinate } = source;
  const wanted = [...source.names, ...reading.names, ...reading.skills];
  if (wanted.includes("*")) {
    const command = commandFor({ coordinate, names: [], every: true }, reading);
    return command && `${start} Use \`--all\` for every skill:\n  ${command}`;
  }
  if (!wanted.every((name) => isValidSkillName(name) || isSkillPath(name))) return undefined;
  const command = commandFor({ coordinate, names: wanted }, reading);
  const noun = new Set(wanted).size === 1 ? "skill" : "skills";
  return command && `${start} Name the ${noun} after the repository:\n  ${command}`;
};

// For `--skill` and `-s`, which `npx skills` takes and nik does not.
export const skillOptionMessage = (option: string, typed: TypedAdd): string => {
  const start = `nik has no \`${option}\`.`;
  const form = `${start} Name the skill after the repository:${FORM}`;
  try {
    return skillHint(start, typed) ?? form;
  } catch (e) {
    return e instanceof CredentialsError ? `${form}\n${e.message}` : form;
  }
};

export const retypeMessage = ({ message, retyped }: RetypeError, typed: TypedAdd): string => {
  const reading = readWords(typed);
  if (reading === undefined || reading.source !== typed.source) return `${message}${FORM}`;
  const names = [...retyped.names, ...reading.names];
  const command = commandFor({ coordinate: retyped.coordinate, names }, reading);
  return `${message}${command === undefined ? FORM : `\n  ${command}`}`;
};
