import { readLock } from "../core/install/lockfile.ts";
import { goneSkill, removeCommand, type GoneSkill } from "../core/gone.ts";
import { nikCommand } from "../core/shell-word.ts";
import type { Scope } from "../core/paths.ts";
import type { PolicyViolation } from "../core/policy.ts";
import { PROJECT_CONFIG_NAME } from "../core/project-config.ts";
import {
  describeAge,
  describeDue,
  describeNewer,
  describeWaiting,
} from "../core/source/release-age.ts";
import { displayLabel, shortId } from "../core/source/revision.ts";
import { otherScope, scopeFlag } from "../core/install/scope.ts";
import {
  type MovedVerdict,
  type OutdatedVerdict,
  type UpdatableVerdict,
  type UpdateVerdict,
} from "../core/source/upstream.ts";
import { fail } from "./prompt.ts";
import { logError, logWarn } from "./report.ts";
import {
  block,
  bold,
  dim,
  joinText,
  pad,
  safe,
  skillName,
  tildify,
  widthOf,
  wrapItems,
  type Printable,
  type SafeText,
} from "./style.ts";
import { plural } from "../core/plural.ts";
import { frameWidth, log } from "./log.ts";

const recordedCount = async (scope: Scope): Promise<number> => {
  try {
    return Object.keys((await readLock(scope)).skills).length;
  } catch {
    return 0;
  }
};

export const emptyScopeMessage = async (scope: Scope): Promise<string> => {
  const other = otherScope(scope);
  const count = await recordedCount(other);
  const base = `Nothing installed (${scope}).`;
  if (count === 0) return base;
  const hint = other === "global" ? "pass -g to see them" : "run from the project to see them";
  return `${base} ${count} in ${other} scope. ${hint}.`;
};

export const sourceGone = (path: string): string => `source no longer has ${path || "this skill"}`;

export const removeHint = (name: string, scope: Scope): SafeText =>
  safe`Run ${dim(removeCommand(name, scope))} to remove it.`;

export const reportModified = (names: string[], remedy: Printable): void => {
  logWarn(
    safe`${plural(names.length, "skill")} modified since install: ${joinText(names.map(skillName))}\n${remedy}`,
  );
};

export const reportDisabled = (names: string[], scope: Scope): void => {
  if (names.length === 0) return;
  log.info(
    safe`${names.length} disabled: ${joinText(names.map(skillName))}\nRun \`nik enable${scopeFlag(scope)}\`.`,
  );
};

export const refuseViolations = (violations: PolicyViolation[], outcome: string): void => {
  if (violations.length === 0) return;
  for (const { name, reason } of violations) logError(safe`${skillName(name)}: ${reason}`);
  fail(
    `${outcome}\nRemove these skills with \`nik remove\`, or allow their sources in ${PROJECT_CONFIG_NAME}.`,
  );
};

export const logSourceBlocked = ({ name, reason }: PolicyViolation, scope: Scope): void => {
  logError(
    safe`${skillName(name)}: ${reason}\nRemove it with \`${removeCommand(name, scope)}\`, or allow its source in ${PROJECT_CONFIG_NAME}.`,
  );
};

export const warnRestored = (name: string): void => {
  logWarn(safe`${skillName(name)}: restored local edits from the source`);
};

export const warnLeftover = (name: string, path: string): void => {
  logWarn(safe`${skillName(name)}: could not remove ${tildify(path)}\nDelete it yourself.`);
};

export const goneReason = ({ path, replacements }: GoneSkill): SafeText => {
  const lost = safe`${sourceGone(path)}.`;
  if (replacements.length === 0) return lost;
  const found = replacements.length === 1 ? "a skill" : `${replacements.length} skills`;
  const places = joinText(replacements.map((other) => other.path || "its root"));
  return safe`${lost} It has ${found} with the same name at ${places}.`;
};

const goneMessage = (gone: GoneSkill, scope: Scope): SafeText => {
  const { name, remove, replacements } = gone;
  const head = safe`${skillName(name)}: ${goneReason(gone)}`;
  if (replacements.length === 0) return safe`${head}\n${removeHint(name, scope)}`;
  const next = replacements.length === 1 ? "add the new one" : "add the one you want";
  const commands = [remove, ...replacements.map(({ add }) => add)];
  return joinText(
    [
      head,
      `To switch, remove the old one, then ${next}:`,
      ...commands.map((command) => safe`  ${dim(command)}`),
    ],
    "\n",
  );
};

const reportPinned = (verdicts: UpdateVerdict[], scope: Scope): void => {
  const names = verdicts.flatMap(({ kind, skill }) =>
    kind === "pinned" ? [skillName(skill.name)] : [],
  );
  if (names.length === 0) return;
  const [have, one] = names.length === 1 ? ["has an update", "it"] : ["have updates", "one"];
  log.info(
    safe`${plural(names.length, "pinned skill")} ${have}: ${joinText(names)}. Run ${dim(`nik update <skill>${scopeFlag(scope)}`)} to update ${one}.`,
  );
};

export const reportVerdicts = (
  verdicts: UpdateVerdict[],
  scope: Scope,
): { moved: MovedVerdict[]; outdated: OutdatedVerdict[]; upToDate: string[] } => {
  const moved: MovedVerdict[] = [];
  const outdated: OutdatedVerdict[] = [];
  const upToDate: string[] = [];
  reportPinned(verdicts, scope);
  for (const verdict of verdicts) {
    const { skill } = verdict;
    switch (verdict.kind) {
      case "unreachable":
        logError(safe`${skillName(skill.name)}: no upstream. ${block(verdict.error)}`);
        break;
      case "gone":
        logError(goneMessage(goneSkill(verdict, scope), scope));
        break;
      case "rewritten":
        logError(
          safe`${skillName(skill.name)}: pinned ref "${verdict.pinnedAs}" was rewritten. ${shortId({ commit: verdict.expected })} → ${shortId({ commit: verdict.actual })}.\nReinstall to accept it.`,
        );
        break;
      case "pinned":
        break;
      case "moved":
        moved.push(verdict);
        break;
      case "outdated":
        outdated.push(verdict);
        break;
      case "up-to-date":
        upToDate.push(skill.name);
        break;
    }
  }
  return { moved, outdated, upToDate };
};

const describeAhead = (verdict: OutdatedVerdict): string =>
  verdict.ahead > 0 ? `${plural(verdict.ahead, "new commit")}` : "content changed";

const cooldownNotes = ({ waiting, newer }: OutdatedVerdict): string[] => [
  ...(waiting ? ["waits for cooldown"] : []),
  ...(newer ? [`${displayLabel(newer.revision)} waits for cooldown`] : []),
];

// A picker row leaves the revision range to its group line.
export const describeCandidate = (verdict: UpdatableVerdict): string =>
  [
    verdict.kind === "moved" ? "no file changes" : describeAhead(verdict),
    ...(verdict.age === undefined ? [] : [describeAge(verdict.age)]),
    ...(verdict.kind === "outdated" ? cooldownNotes(verdict) : []),
  ].join(", ");

const ageNotes = (verdict: OutdatedVerdict): string[] => [
  ...(verdict.age === undefined ? [] : [describeAge(verdict.age)]),
  ...cooldownNotes(verdict),
  ...(verdict.newer ? [describeDue(verdict.newer.dueIn)] : []),
];

// A local source has no revision labels, so its row says what changed instead.
export const changeLabel = (verdict: OutdatedVerdict): string =>
  revisionRange(verdict) || "content changed";

// In a terminal, notes that pass the frame width continue on lines aligned under the first note.
// Piped, the row stays whole.
const wrapNotes = (lead: SafeText, notes: string[], width = frameWidth()): SafeText[] => {
  if (width === undefined) return [safe`${lead}${notes.join(", ")}`.trimEnd()];
  const indent = widthOf(lead);
  const lines: string[] = [];
  for (const [index, note] of notes.entries()) {
    const piece = index < notes.length - 1 ? `${note},` : note;
    const last = lines.at(-1);
    const joined = `${last} ${piece}`;
    if (last !== undefined && indent + Bun.stringWidth(joined) <= width)
      lines[lines.length - 1] = joined;
    else lines.push(piece);
  }
  const [first = "", ...rest] = lines;
  return [
    safe`${lead}${first}`.trimEnd(),
    ...rest.map((line) => safe`${" ".repeat(indent)}${line}`),
  ];
};

const outdatedRows = (verdicts: OutdatedVerdict[]): Map<string, SafeText[]> => {
  const nameWidth = Math.max(...verdicts.map(({ skill }) => widthOf(skill.name)));
  const rangeWidth = Math.max(...verdicts.map((verdict) => widthOf(changeLabel(verdict))));
  const row = (verdict: OutdatedVerdict): SafeText[] =>
    wrapNotes(
      safe`  ${pad(skillName(verdict.skill.name), nameWidth)}  ${pad(changeLabel(verdict), rangeWidth)}  `,
      ageNotes(verdict),
    );
  const groups = Map.groupBy(verdicts, ({ skill }) => skill.source);
  return new Map([...groups].map(([source, items]) => [source, items.flatMap(row)]));
};

export const reportOutdated = (verdicts: UpdatableVerdict[]): void => {
  const outdated = verdicts.filter((verdict) => verdict.kind === "outdated");
  for (const [source, rows] of outdatedRows(outdated)) {
    log.message([bold(friendlySource(source)), ...rows]);
  }
  const moved = verdicts.filter((verdict) => verdict.kind === "moved");
  if (moved.length === 0) return;
  const names = joinText(moved.map(({ skill }) => skillName(skill.name)));
  log.info(safe`${moved.length} moved without file changes: ${names}`);
};

// Worst last, so the outcome that needs attention ends the line.
const CHECK_ORDER: UpdateVerdict["kind"][] = [
  "up-to-date",
  "moved",
  "pinned",
  "outdated",
  "gone",
  "rewritten",
  "unreachable",
];

export const checkSummary = (verdicts: UpdateVerdict[], blocked: number, scope: Scope): string => {
  const total = verdicts.length + blocked;
  const checked = blocked > 0 ? `${verdicts.length} of ${total}` : `${total}`;
  const notes = CHECK_ORDER.flatMap((kind) => {
    const count = verdicts.filter((verdict) => verdict.kind === kind).length;
    return count > 0 ? [`${count} ${kind.replaceAll("-", " ")}`] : [];
  });
  if (blocked > 0) notes.push(`${blocked} blocked`);
  const head = `Checked ${checked} ${total === 1 ? "skill" : "skills"} (${scope}).`;
  return notes.length > 0 ? `${head} ${notes.join(", ")}.` : head;
};

export const reportWaiting = (verdict: UpdatableVerdict, scope: Scope): void => {
  const { skill, upstream, age = 0 } = verdict;
  log.info(
    safe`${skillName(skill.name)}: ${describeWaiting(displayLabel(upstream), age)}\nRun ${dim(nikCommand("update", [skill.name], [scopeFlag(scope).trim()]))} to update it now.`,
  );
};

// Skills that move to an older release because a newer one still waits, one line per newer release.
export const reportNewer = (verdicts: UpdatableVerdict[], scope: Scope): void => {
  const held = verdicts.flatMap((verdict) =>
    verdict.kind === "outdated" && verdict.newer
      ? [{ name: verdict.skill.name, source: verdict.skill.source, newer: verdict.newer }]
      : [],
  );
  const groups = Map.groupBy(held, ({ source, newer }) =>
    JSON.stringify([source, newer.revision.commit]),
  );
  for (const items of groups.values()) {
    const { revision, dueIn } = items[0]!.newer;
    const names = items.map(({ name }) => name);
    const flag = scopeFlag(scope);
    const [command, them] =
      names.length === 1
        ? [nikCommand("update", names, [flag.trim()]), "it"]
        : [`nik update <skill>${flag}`, "one"];
    log.info(
      safe`${wrapItems(`${describeNewer(displayLabel(revision), dueIn)}:`, names.map(skillName))}\nRun ${dim(command)} to update ${them} to ${displayLabel(revision)} now.`,
    );
  }
};

export const revisionRange = (verdict: UpdatableVerdict): string => {
  const to = displayLabel(verdict.upstream);
  return to ? `${displayLabel(verdict.skill)} → ${to}` : "";
};

export const friendlySource = (source: string): string =>
  source
    .replace(/^(https?:\/\/|ssh:\/\/|git@|file:\/\/)/u, "")
    .replace(/^github\.com[:/]/u, "")
    .replace(/\.git$/u, "");

export const groupLabel = (source: string, items: UpdatableVerdict[]): SafeText => {
  const name = bold(friendlySource(source));
  const oldTags = new Set(items.map((verdict) => displayLabel(verdict.skill)));
  const newTags = new Set(items.map((verdict) => displayLabel(verdict.upstream)));
  if (oldTags.size !== 1 || newTags.size !== 1) return name;
  const [oldTag] = oldTags;
  const [newTag] = newTags;
  return newTag === "" || oldTag === newTag ? name : safe`${name} (${`${oldTag} → ${newTag}`})`;
};
