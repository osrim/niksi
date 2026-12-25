import { S_WARN } from "@clack/prompts";
import { join } from "node:path";
import type { AgentId } from "../core/install/agents.ts";
import { sharedNames, type ListedSkill, type Listing } from "../core/source/listing.ts";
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
  LOCAL_PREFIX,
  sameSkill,
  sourceMatches,
  type Source,
} from "../core/source/index.ts";
import { UnreachableError } from "../core/source/git.ts";
import { displayLabel } from "../core/source/revision.ts";
import type { UpdatableVerdict } from "../core/source/upstream.ts";
import { USAGE_ERROR } from "../core/usage.ts";
import { withFileCount } from "./flow.ts";
import { askMultiselect, fail, isInteractive, requireTTY, unwrap, withSpinner } from "./prompt.ts";
import { groupPicker, type PickerOption } from "./group-picker.ts";
import type { Choice } from "./search-picker.ts";
import { requireDistinct } from "./refusal.ts";
import { describeCandidate, friendlySource, groupLabel } from "./status.ts";
import {
  joinText,
  oneLine,
  pad,
  safe,
  skillName,
  softOrange,
  truncate,
  widthOf,
  type Printable,
  type SafeText,
} from "./style.ts";
import { plural } from "../core/plural.ts";
import { skillWord } from "../core/shell-word.ts";
import { frameWidth, log, logRows } from "./log.ts";
import { isTypable, untypableLines } from "./skill-word.ts";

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

export const skillOption = (row: PickerRow, isNameShared = false): Choice<string> => {
  const reason = row.why ?? row.mark ?? (row.held === true ? "installed" : undefined);
  const hint = [reason, oneLine(row.skill.description)].filter(Boolean).join(" • ");
  const name = row.held === true ? row.skill.name : skillName(row.skill.name);
  const glyph = row.mark === undefined ? "" : safe`  ${softOrange(S_WARN)}`;
  return {
    value: row.skill.selector,
    label: safe`${name}${glyph}`,
    // A name can select one of the skills that share it, so that skill shows its path too.
    ...(isNameShared || row.skill.selector !== row.skill.name ? { detail: row.skill.path } : {}),
    ...(hint === "" ? {} : { hint }),
    ...(row.held === true ? { disabled: true } : {}),
  };
};

const DESCRIPTION_WIDTH = 60;
// For a terminal that does not report its size: 80 columns less the frame.
const UNKNOWN_WIDTH = 77;

// Each row starts with the word that selects its skill when pasted after the coordinate.
// Without a width, the reader is a script or an agent, and gets the whole description.
export const skillRows = (
  rows: PickerRow[],
  width = process.stdout.isTTY ? (frameWidth() ?? UNKNOWN_WIDTH) : undefined,
): SafeText[] => {
  const options = rows.map((row) => ({ ...skillOption(row), word: skillWord(row.skill.selector) }));
  const nameWidth = Math.max(...options.map(({ word }) => widthOf(word)));
  const room = width === undefined ? undefined : width - nameWidth - 4;
  const shown = (hint: Printable): Printable => {
    if (room === undefined) return hint;
    // With no room at all, the row wraps.
    const columns = room > 0 ? Math.min(DESCRIPTION_WIDTH, room) : DESCRIPTION_WIDTH;
    return truncate(hint, columns, { preferTruncationOnSpace: true });
  };
  return options.map(({ word, hint = "" }) =>
    safe`  ${pad(skillName(word), nameWidth)}  ${shown(hint)}`.trimEnd(),
  );
};

// A skill that no pasted word selects gets no row, so each row is safe to paste.
export const printSkills = (rows: PickerRow[]): void => {
  const typable = rows.filter((row) => isTypable(row.skill.selector));
  if (typable.length > 0) logRows(skillRows(typable));
  const untypable = untypableLines(rows.map((row) => row.skill.selector));
  if (untypable.length > 0) log.info(untypable);
};

const pickFrom = async (source: string, offered: PickerRow[]): Promise<ListedSkill[]> => {
  if (!isInteractive()) printSkills(offered);
  requireTTY("nik add needs to know which skills", COORDINATE_REMEDY);
  const shared = sharedNames(offered.map((row) => row.skill));
  const picked = new Set(
    await askMultiselect({
      message: "Select skills to add",
      options: offered.map((row) => skillOption(row, shared.has(row.skill.name))),
      noun: "skill",
      required: true,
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
  alsoRead: ListedSkill[],
): Promise<Shortfalls> => {
  const { listing, lock, scope, agents } = selection;
  const { offered: skills, source, rev } = listing;
  const shortfalls: Shortfalls = { approved: new Map(), changedMissing: new Set() };
  const candidates = skills.filter((skill) => {
    const entry = lock.skills[skill.name];
    return entry !== undefined && sameSkill(entry, { source: source.id, path: skill.path });
  });
  if (candidates.length === 0) return shortfalls;
  const message = safe`Checking ${plural(candidates.length, "installed skill")} against ${source.display}`;
  const integrities = await withSpinner(
    message,
    async (show) => {
      const wanted = [...new Set([...candidates, ...alsoRead])];
      const read = await source.readSkills(
        wanted.map(({ path }) => ({ commit: rev.commit, path })),
        withFileCount(message, show),
      );
      const pairs: [ListedSkill, string][] = [];
      for (const [index, skill] of candidates.entries()) {
        const files = read[index]!;
        if (files instanceof UnreachableError) throw files;
        // The review reads a broken skill again when it is chosen, and reports it.
        if (!(files instanceof Error)) pairs.push([skill, integrityOf(files)]);
      }
      return pairs;
    },
    (checked) => `Checked ${plural(checked.length, "installed skill")}`,
  );
  for (const [skill, integrity] of integrities) {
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
  const chooseWithoutAsking = (): ListedSkill[] | undefined => {
    if (requested.length === 0 && options.all) {
      const addable = skills.filter((skill) => held(skill) === undefined);
      requireDistinct(addable, source.id);
      return addable;
    }
    const named = requested.length > 0 ? requested : skills;
    if (requested.length === 0 && named.length !== 1) return undefined;
    for (const skill of named) {
      const why = held(skill);
      if (why) failHeld(skill, why);
    }
    return named;
  };
  const preselected = chooseWithoutAsking();
  // The review reads the chosen skills next, so the same request gets them.
  const { approved: lacking, changedMissing } = await shortfallsByPath(
    selection,
    held,
    preselected ?? [],
  );
  const complete = (skill: ListedSkill): boolean => {
    const missing = lacking.get(skill.path);
    return missing !== undefined && shortfallEmpty(missing);
  };
  const alreadyIn = options.copyPath
    ? `already at ${options.copyPath}, skipped`
    : `already in ${agents.join(", ")}, skipped`;
  const skipComplete = (skill: ListedSkill): void =>
    log.info(safe`${skillName(skill.name)}: ${alreadyIn}`);
  const split = (chosen: ListedSkill[]): Picked => {
    const picked: Picked = { skills: [], extend: [], restore: new Set() };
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

  if (preselected) {
    if (!options.all || requested.length > 0) {
      for (const skill of preselected.filter(complete)) skipComplete(skill);
    }
    return split(preselected);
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
    return split([]);
  }

  return split(await pickFrom(source.id, rows));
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

const expandSources = (args: string[], lock: Lockfile, recorded: string[]): string[] => {
  const names: string[] = [];
  const unknown: string[] = [];
  for (const arg of args) {
    if (!arg.includes("/")) {
      if (!recorded.includes(arg)) unknown.push(arg);
      names.push(arg);
      continue;
    }
    const coordinate = parseSourceOrFail(arg);
    const matched = recorded.filter((name) => sourceMatches(lock.skills[name]!, coordinate));
    if (matched.length === 0) unknown.push(arg);
    names.push(...matched);
  }
  if (unknown.length > 0) {
    fail(safe`Not recorded: ${unknown.join(", ")}\nRecorded: ${joinText(recorded.map(skillName))}`);
  }
  return [...new Set(names)];
};

const REQUESTED_STATE = { disable: "disabled", enable: "enabled" } as const;

interface RecordedSelection {
  command: keyof typeof REQUESTED_STATE;
  lock: Lockfile;
  locations: Map<string, Location>;
  offered: string[];
  all: boolean | undefined;
}

export const selectRecorded = async (
  args: string[],
  { command, lock, locations, offered, all }: RecordedSelection,
): Promise<{ names: string[]; asked: boolean }> => {
  const recorded = Object.keys(lock.skills).toSorted();
  let requested = expandSources(args, lock, recorded);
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
