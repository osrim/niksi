import { S_WARN, unicodeOr } from "@clack/prompts";
import { join } from "node:path";
import type { AgentId } from "../core/install/agents.ts";
import type { ListedSkill, Listing } from "../core/source/listing.ts";
import { occupiedAgents } from "../core/install/link.ts";
import {
  locationDisplayPath,
  locationPresent,
  shortfallEmpty,
  shortfallOf,
  type Location,
  type Shortfall,
} from "../core/install/destination.ts";
import type { RunReport } from "../core/run-report.ts";
import { isApproved, type LockEntry, type Lockfile } from "../core/install/lockfile.ts";
import { integrityOf } from "../core/skill/integrity.ts";
import type { Scope } from "../core/paths.ts";
import { scopeFlag } from "../core/install/scope.ts";
import { parseSource, type Coordinate } from "../core/source/coordinate.ts";
import {
  coordinateFor,
  coversHome,
  LOCAL_PREFIX,
  sameSkill,
  sourceMatches,
  type Source,
} from "../core/source/index.ts";
import { displayLabel } from "../core/source/revision.ts";
import type { UpdatableVerdict } from "../core/source/upstream.ts";
import { USAGE_ERROR, usageError } from "../core/usage.ts";
import { askMultiselect, fail, requireTTY, unwrap, withSpinner, type Choice } from "./prompt.ts";
import { groupPicker, type PickerOption } from "./group-picker.ts";
import { requireDistinct } from "./refusal.ts";
import { describeCandidate, friendlySource, groupLabel } from "./status.ts";
import {
  green,
  joinText,
  safe,
  skillName,
  softOrange,
  summarize,
  unstruck,
  type SafeText,
} from "./style.ts";
import { refuseUnknownSkills, type RecordedCommand } from "./unknown-skills.ts";
import { plural } from "../core/plural.ts";
import { log } from "./log.ts";

const COORDINATE_REMEDY = "Pass skill names, owner/repo/skill, or --all.";
const SELECTION_REMEDY = "Pass skill names or --all.";

export const groupOptionsBySource = <T>(
  items: T[],
  sourceOf: (item: T) => string,
  labelOf: (source: string, items: T[]) => string,
  optionOf: (item: T) => PickerOption,
): Record<string, PickerOption[]> => {
  // A label such as `constructor` must not read an inherited property.
  const groups = Object.create(null) as Record<string, PickerOption[]>;
  for (const [source, rows] of Map.groupBy(items, sourceOf)) {
    const label = labelOf(source, rows);
    groups[label] = [...(groups[label] ?? []), ...rows.map(optionOf)];
  }
  return groups;
};

export interface PickerRow {
  skill: ListedSkill;
  held?: boolean;
  why?: string;
  mark?: string;
}

const HELD_GLYPH = unicodeOr("✓", "*");

// A skill that its name does not select shows its path.
const pathLabel = (skill: ListedSkill): string =>
  skill.selector === skill.name ? "" : `  ${skill.path}`;

const unmanagedMark = (skill: ListedSkill, scope: Scope, agents: AgentId[]): string | undefined => {
  const where = occupiedAgents(skill.name, scope).filter((agent) => agents.includes(agent));
  return where.length === 0 ? undefined : `unmanaged in ${where.join(", ")}`;
};

const offerableRow = (skill: ListedSkill, scope: Scope, agents: AgentId[]): PickerRow => {
  const row: PickerRow = { skill };
  const mark = unmanagedMark(skill, scope, agents);
  if (mark !== undefined) row.mark = mark;
  return row;
};

export const skillOption = (row: PickerRow): Choice<string> => {
  const hint =
    row.why ?? row.mark ?? (row.held === true ? undefined : summarize(row.skill.description));
  const name = row.held === true ? row.skill.name : skillName(row.skill.name);
  const glyph =
    row.held === true
      ? unstruck(safe`  ${green(HELD_GLYPH)}`)
      : row.mark === undefined
        ? ""
        : safe`  ${softOrange(S_WARN)}`;
  return {
    value: row.skill.selector,
    label: safe`${name}${pathLabel(row.skill)}${glyph}`,
    ...(hint !== undefined ? { hint } : {}),
    ...(row.held === true ? { disabled: true } : {}),
  };
};

const pickFrom = async (
  message: string,
  source: string,
  offered: PickerRow[],
): Promise<ListedSkill[]> => {
  requireTTY("nik add needs to know which skills", COORDINATE_REMEDY);
  const picked = new Set(
    await askMultiselect({
      message: safe`${message} from ${friendlySource(source)}. ${plural(offered.length, "skill")}.`,
      options: offered.map(skillOption),
      required: false,
    }),
  );
  const chosen = offered.filter((row) => picked.has(row.skill.selector)).map((row) => row.skill);
  requireDistinct(chosen, source);
  return chosen;
};

const listHeld = (held: PickerRow[], skipped: (row: PickerRow) => string): void => {
  for (const row of held) {
    log.info(safe`${skillName(row.skill.name)}: ${row.why ?? skipped(row)}`);
  }
};

export interface Extension {
  skill: ListedSkill;
  agents: AgentId[];
}

interface Picked {
  skills: ListedSkill[];
  extend: Extension[];
  // Skills whose path copy was missing when picked: placing them must not replace what appeared since.
  restore: Set<string>;
  asked: boolean;
}

interface AddSelection {
  listing: Listing;
  // The skills that the command names. None: `add` offers the listing.
  requested: ListedSkill[];
  lock: Lockfile;
  scope: Scope;
  agents: AgentId[];
  options: { all?: boolean | undefined; copy: boolean; copyPath?: string | undefined };
}

interface Held {
  why: string;
  command: "nik remove" | "nik enable";
}

interface Shortfalls {
  approved: Map<string, Shortfall>;
  // Path copies that are missing while their upstream content changed: they go to review.
  changedMissing: Set<string>;
}

const shortfallsByPath = async (
  selection: AddSelection,
  held: (skill: ListedSkill) => Held | undefined,
): Promise<Shortfalls> => {
  const { listing, lock, scope, agents } = selection;
  const { offered: skills, source, rev } = listing;
  const shortfalls: Shortfalls = { approved: new Map(), changedMissing: new Set() };
  const candidates = skills.filter((skill) => {
    const entry = lock.skills[skill.name];
    return entry !== undefined && sameSkill(entry, { source: source.id, path: skill.path });
  });
  if (candidates.length === 0) return shortfalls;
  const pairs = await withSpinner(
    safe`Checking ${plural(candidates.length, "installed skill")} against ${source.display}`,
    () =>
      Promise.all(
        candidates.map(async (skill): Promise<[ListedSkill, string]> => [
          skill,
          integrityOf(await source.fetchFiles(rev.commit, skill.path)),
        ]),
      ),
    (checked) => `Checked ${plural(checked.length, "installed skill")}`,
  );
  for (const [skill, integrity] of pairs) {
    if (held(skill) !== undefined) continue;
    const entry = lock.skills[skill.name]!;
    const shortfall = await shortfallOf({ name: skill.name, ...entry }, scope, agents);
    if (isApproved(lock, skill.name, { source: source.id, path: skill.path, integrity })) {
      shortfalls.approved.set(skill.path, shortfall);
    } else if (shortfall.restore) {
      shortfalls.changedMissing.add(skill.path);
    }
  }
  return shortfalls;
};

const extendRow = (skill: ListedSkill, scope: Scope, missing: Shortfall): PickerRow => {
  if (missing.restore) return { skill, why: "missing" };
  const mark = unmanagedMark(skill, scope, missing.agents);
  return mark === undefined
    ? { skill, why: `not in ${missing.agents.join(", ")}` }
    : { skill, mark };
};

const recordedLocation = (entry: LockEntry): string =>
  entry.source.startsWith(LOCAL_PREFIX)
    ? join(coordinateFor(entry.source), entry.path)
    : [friendlySource(entry.source), entry.path].filter(Boolean).join("/");

const installedElsewhere = (entry: LockEntry, source: Source, path: string): string | undefined =>
  sameSkill(entry, { source: source.id, path }) ? undefined : recordedLocation(entry);

export const pickSkillsToAdd = async (selection: AddSelection): Promise<Picked> => {
  const { listing, requested, lock, scope, agents, options } = selection;
  const { offered: skills, source } = listing;
  const held = (skill: ListedSkill): Held | undefined => {
    const entry = lock.skills[skill.name];
    if (entry === undefined) return undefined;
    const command = "nik remove";
    const elsewhere = installedElsewhere(entry, source, skill.path);
    if (elsewhere) return { why: `installed from ${elsewhere}`, command };
    if (entry.disabled) return { why: "disabled", command: "nik enable" };
    if ((entry.copy === true) !== options.copy) {
      return { why: `installed as a ${entry.copy ? "copy" : "link"}`, command };
    }
    if (entry.copyPath !== options.copyPath) {
      return {
        why: entry.copyPath
          ? `installed as a path copy at ${entry.copyPath}`
          : "installed as an agent copy",
        command,
      };
    }
    return undefined;
  };
  const failHeld = (skill: ListedSkill, { why, command }: Held): never =>
    fail(
      safe`${skill.name} is already ${why}.\nRun \`${command} ${skill.name}${scopeFlag(scope)}\` first.`,
    );
  const { approved: lacking, changedMissing } = await shortfallsByPath(selection, held);
  const complete = (skill: ListedSkill): boolean => {
    const missing = lacking.get(skill.path);
    return missing !== undefined && shortfallEmpty(missing);
  };
  const alreadyIn = options.copyPath
    ? `already at ${options.copyPath}, skipped`
    : `already in ${agents.join(", ")}, skipped`;
  const skipComplete = (skill: ListedSkill): void =>
    log.info(safe`${skillName(skill.name)}: ${alreadyIn}`);
  const split = (chosen: ListedSkill[], asked: boolean): Picked => {
    const picked: Picked = { skills: [], extend: [], restore: new Set(), asked };
    for (const skill of chosen) {
      const missing = lacking.get(skill.path);
      if (missing?.restore === true || changedMissing.has(skill.path)) {
        picked.restore.add(skill.name);
      }
      if (missing === undefined) picked.skills.push(skill);
      else if (!shortfallEmpty(missing)) picked.extend.push({ skill, agents: missing.agents });
    }
    return picked;
  };

  if (requested.length > 0) {
    for (const skill of requested) {
      const why = held(skill);
      if (why) failHeld(skill, why);
    }
    for (const skill of requested.filter(complete)) skipComplete(skill);
    return split(requested, false);
  }

  if (options.all) {
    const offered = skills.filter((skill) => held(skill) === undefined);
    requireDistinct(offered, source.id);
    return split(offered, false);
  }

  if (skills.length === 1) {
    const only = skills[0]!;
    const why = held(only);
    if (why) failHeld(only, why);
    if (complete(only)) skipComplete(only);
    return split([only], false);
  }

  const rows = skills.map((skill): PickerRow => {
    if (lock.skills[skill.name] === undefined) return offerableRow(skill, scope, agents);
    const reason = held(skill);
    if (reason) return { skill, held: true, why: `${reason.why}, use ${reason.command}` };
    if (changedMissing.has(skill.path)) return { skill, why: "missing" };
    const missing = lacking.get(skill.path);
    if (missing === undefined || shortfallEmpty(missing)) return { skill, held: true };
    return extendRow(skill, scope, missing);
  });
  if (rows.every((row) => row.held === true)) {
    listHeld(rows, (row) =>
      complete(row.skill) ? alreadyIn : "already installed, use nik update",
    );
    return split([], false);
  }

  return split(await pickFrom("Select skills to add", source.id, rows), true);
};

export const pickUpdates = async (
  updatable: UpdatableVerdict[],
  report: RunReport,
): Promise<string[]> => {
  requireTTY("nik update needs to know which skills", SELECTION_REMEDY, report);
  const headings = new Map<string, SafeText>();
  const groups = groupOptionsBySource(
    updatable,
    (verdict) => verdict.skill.source,
    (source, verdicts) => {
      const heading = groupLabel(source, verdicts);
      headings.set(String(heading), heading);
      return String(heading);
    },
    (verdict) => ({
      value: verdict.skill.name,
      label: skillName(verdict.skill.name),
      detail: `: ${describeCandidate(verdict)}`,
    }),
  );
  return unwrap(
    await groupPicker({
      message: "Select skills to update",
      groups,
      heading: (group) => headings.get(group) ?? group,
      noun: "skill",
      echo: (picked, offered) => `${picked.length} of ${offered} selected`,
    }),
  );
};

const stateLabel = (name: string, entry: LockEntry, location: Location): string => {
  if (!locationPresent(location)) return entry.disabled ? "[disabled]" : "[missing]";
  const path = locationDisplayPath(name, location);
  return `[${location.kind === "path-copy" ? `${path} copy` : path}]`;
};

interface RecordedPicker {
  command: string;
  names: string[];
  lock: Lockfile;
  locations: Map<string, Location>;
}

export const pickRecorded = async ({
  command,
  names,
  lock,
  locations,
}: RecordedPicker): Promise<string[]> => {
  requireTTY(`nik ${command} needs to know which skills`, SELECTION_REMEDY);
  const groups = groupOptionsBySource(
    names,
    (name) => friendlySource(lock.skills[name]!.source),
    (source, rows) => `${source} (${plural(rows.length, "skill")})`,
    (name) => {
      const entry = lock.skills[name]!;
      return {
        value: name,
        label: skillName(name),
        detail: `: ${displayLabel(entry)} ${stateLabel(name, entry, locations.get(name)!)}`,
      };
    },
  );
  return unwrap(
    await groupPicker({
      message: `Select skills to ${command}`,
      groups,
      noun: "skill",
      echo: (picked) => (picked.length === 0 ? "none" : joinText(picked.map(skillName))),
    }),
  );
};

const SOURCE_ONLY =
  "Pass the skill name, or the source alone: owner/repo, a Git URL, or a local path.";

const parseSourceOrFail = (raw: string): Coordinate => {
  try {
    return parseSource(raw, SOURCE_ONLY);
  } catch (e) {
    if ((e as Error).name === USAGE_ERROR) throw e;
    return fail((e as Error).message);
  }
};

// An argument with a slash names a source, and selects every skill recorded from it.
const selectArgument = (arg: string, lock: Lockfile): string[] => {
  if (!arg.includes("/")) return lock.skills[arg] === undefined ? [] : [arg];
  const coordinate = parseSourceOrFail(arg);
  if (coversHome(coordinate, Object.values(lock.skills))) {
    throw usageError(
      `${arg} is not one source: it holds your whole home directory.\nCheck the command for an empty variable, or pass skill names.`,
    );
  }
  return Object.keys(lock.skills)
    .toSorted()
    .filter((name) => sourceMatches(lock.skills[name]!, coordinate));
};

interface RecordedArguments {
  command: RecordedCommand;
  scope: Scope;
  lock: Lockfile;
}

export const expandSources = async (
  args: string[],
  { command, scope, lock }: RecordedArguments,
): Promise<string[]> => {
  const selected = args.map((arg) => ({ arg, names: selectArgument(arg, lock) }));
  await refuseUnknownSkills({
    command,
    scope,
    lock,
    typed: selected.filter(({ names }) => names.length === 0).map(({ arg }) => arg),
    installed: Object.keys(lock.skills).toSorted(),
    select: selectArgument,
  });
  return [...new Set(selected.flatMap(({ names }) => names))];
};

const REQUESTED_STATE = { disable: "disabled", enable: "enabled" } as const;

interface RecordedSelection extends RecordedArguments {
  command: keyof typeof REQUESTED_STATE;
  locations: Map<string, Location>;
  offered: string[];
  all: boolean | undefined;
}

export const selectRecorded = async (
  args: string[],
  { command, scope, lock, locations, offered, all }: RecordedSelection,
): Promise<{ names: string[]; asked: boolean }> => {
  let requested = await expandSources(args, { command, scope, lock });
  if (requested.length === 0 && all) requested = offered;
  if (requested.length === 0) {
    if (offered.length === 0) return { names: [], asked: false };
    return { names: await pickRecorded({ command, names: offered, lock, locations }), asked: true };
  }
  for (const name of requested) {
    if (!offered.includes(name)) {
      log.info(safe`${skillName(name)}: already ${REQUESTED_STATE[command]}`);
    }
  }
  return { names: requested.filter((name) => offered.includes(name)), asked: false };
};
