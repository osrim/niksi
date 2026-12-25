import { onlyCopies } from "../core/install/destination.ts";
import { displayPath } from "../core/install/link.ts";
import { LockfileError, readLock, type Lockfile } from "../core/install/lockfile.ts";
import { otherScope } from "../core/install/scope.ts";
import { findUnmanaged } from "../core/install/unmanaged.ts";
import { tildify, type Scope } from "../core/paths.ts";
import { nikCommand } from "../core/shell-word.ts";
import { nearest } from "../core/suggest.ts";
import { lockfileProblem } from "./errors.ts";
import { fail } from "./prompt.ts";
import { block, joinText, safe, skillName, type SafeText } from "./style.ts";

export type RecordedCommand = "remove" | "update" | "disable" | "enable";

export interface UnknownSkills {
  command: RecordedCommand;
  scope: Scope;
  lock: Lockfile;
  // What the user typed that selects nothing in this scope.
  typed: string[];
  // The names the command accepts in this scope.
  installed: string[];
  // The skills an argument selects in a lockfile. By default, an argument is a skill name.
  select?: (typed: string, lock: Lockfile) => string[];
}

interface Answer {
  lines: SafeText[];
  explained: string[];
}

const byName = (typed: string, lock: Lockfile): string[] =>
  lock.skills[typed] === undefined ? [] : [typed];

const paste = (command: string, args: string[], scope: Scope): string =>
  nikCommand(command, args, [scope === "global" ? "-g" : "-p"]);

const are = (items: unknown[]): string => (items.length === 1 ? "is" : "are");

const names = (items: string[]): SafeText => joinText(items.map(skillName));

type State = "ready" | "disabled" | "done" | "only-copy";

const stateOf = async (
  command: RecordedCommand,
  name: string,
  lock: Lockfile,
  scope: Scope,
): Promise<State> => {
  const entry = lock.skills[name]!;
  const disabled = entry.disabled === true;
  if (command === "update" && disabled) return "disabled";
  if (command === "enable" && !disabled) return "done";
  if (command !== "disable") return "ready";
  if (disabled) return "done";
  return (await onlyCopies({ name, ...entry }, scope)).length > 0 ? "only-copy" : "ready";
};

const recordedElsewhere = async (
  { command, typed, select = byName }: UnknownSkills,
  lock: Lockfile,
  scope: Scope,
): Promise<Answer> => {
  const skills: Record<State, Set<string>> = {
    ready: new Set(),
    disabled: new Set(),
    done: new Set(),
    "only-copy": new Set(),
  };
  const explained: string[] = [];
  const args: string[] = [];
  for (const arg of typed) {
    const selected = select(arg, lock);
    if (selected.length === 0) continue;
    explained.push(arg);
    const states = await Promise.all(selected.map((name) => stateOf(command, name, lock, scope)));
    for (const [index, name] of selected.entries()) skills[states[index]!].add(name);
    if (states.includes("ready")) args.push(arg);
  }

  const lines: SafeText[] = [];
  const say = (state: State, text: (found: string[]) => SafeText): void => {
    const found = [...skills[state]];
    if (found.length > 0) lines.push(text(found));
  };
  say(
    "done",
    (found) => safe`${names(found)} ${are(found)} already ${command}d in ${scope} scope.`,
  );
  say(
    "only-copy",
    (found) =>
      safe`${names(found)} ${are(found)} installed in ${scope} scope, but disabling would delete the only copy.`,
  );
  say(
    "disabled",
    (found) =>
      safe`${names(found)} ${are(found)} disabled in ${scope} scope.\nRun \`${paste("enable", found, scope)}\` first.`,
  );
  say(
    "ready",
    (found) =>
      safe`${names(found)} ${are(found)} ${command === "enable" ? "disabled" : "installed"} in ${scope} scope.\nRun \`${paste(command, args, scope)}\`.`,
  );
  return { lines, explained };
};

const untrackedFolders = async (typed: string[], lock: Lockfile, scope: Scope): Promise<Answer> => {
  const { skills, skipped } = await findUnmanaged(scope, lock, typed);
  const found = [
    ...skills.map(({ name, dirs }) => ({ name, paths: dirs })),
    ...skipped.map(({ name, paths }) => ({ name, paths })),
  ];
  const lines = found.map(
    ({ name, paths }) =>
      safe`${skillName(name)} is in ${joinText(paths.map(displayPath))}, but niksi does not track it.`,
  );
  if (skills.length > 0) {
    const adoptable = skills.map(({ name }) => name);
    lines.push(
      safe`Run \`${paste("adopt", adoptable, scope)}\` to track ${adoptable.length === 1 ? "it" : "them"}.`,
    );
  }
  return { lines, explained: found.map(({ name }) => name) };
};

// A source gets no guess, because `hand/off` is not a misspelled skill name.
const suggestions = (typed: string[], installed: string[]): SafeText[] => {
  const guesses = typed.map((arg) => (arg.includes("/") ? undefined : nearest(arg, installed)));
  const known = [...new Set(guesses.filter((guess) => guess !== undefined))];
  const lines: SafeText[] = [];
  if (known.length > 0) lines.push(safe`Did you mean ${names(known)}?`);
  if (guesses.includes(undefined)) {
    lines.push(safe`Installed: ${installed.length === 0 ? "none" : names(installed)}`);
  }
  return lines;
};

const readProblem = (error: unknown): SafeText =>
  error instanceof LockfileError
    ? lockfileProblem(error, tildify(error.file))
    : block((error as Error).message);

export const unknownSkillsMessage = async (unknown: UnknownSkills): Promise<SafeText> => {
  const { scope, lock, installed } = unknown;
  const typed = [...new Set(unknown.typed)];
  const other = otherScope(scope);
  const lines = [safe`Not installed (${scope}): ${typed.join(", ")}`];
  const explained = new Set<string>();
  // A lookup that fails must not hide the first error.
  const add = async (lookup: Promise<Answer>): Promise<void> => {
    const answer = await lookup.catch(() => ({ lines: [], explained: [] }));
    lines.push(...answer.lines);
    for (const item of answer.explained) explained.add(item);
  };

  const otherLock = await readLock(other).catch((error: unknown) => readProblem(error));
  const readable = "skills" in otherLock;
  if (readable) await add(recordedElsewhere({ ...unknown, typed }, otherLock, other));
  await add(untrackedFolders(typed, lock, scope));
  if (readable) {
    const rest = typed.filter((name) => !explained.has(name));
    await add(untrackedFolders(rest, otherLock, other));
  }

  lines.push(
    ...suggestions(
      typed.filter((name) => !explained.has(name)),
      installed,
    ),
  );
  if (!readable) lines.push(safe`Could not check ${other} scope: ${otherLock}`);
  return joinText(lines, "\n");
};

export const refuseUnknownSkills = async (unknown: UnknownSkills): Promise<void> => {
  if (unknown.typed.length > 0) fail(await unknownSkillsMessage(unknown));
};
