import * as p from "@clack/prompts";
import { basename, join } from "node:path";
import type { AgentId } from "../core/install/agents.ts";
import { pathInRoot, selector, type DiscoveredSkill } from "../core/source/discover.ts";
import { occupiedAgents } from "../core/install/link.ts";
import {
  locationDisplayPath,
  locationPresent,
  shortfallEmpty,
  shortfallOf,
  type Location,
  type Shortfall,
} from "../core/install/destination.ts";
import { nearest } from "../core/suggest.ts";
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
import { displayLabel, type Revision } from "../core/source/revision.ts";
import type { UpdatableVerdict } from "../core/source/upstream.ts";
import { USAGE_ERROR } from "../core/usage.ts";
import { fail, requireTTY, unwrap, withSpinner } from "./prompt.ts";
import { groupPicker, type PickerOption } from "./group-picker.ts";
import { describeCandidate, friendlySource, groupLabel } from "./status.ts";
import {
  escapeControl,
  escapeLine,
  green,
  skillName,
  softOrange,
  summarize,
  unstruck,
} from "./style.ts";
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

const givenPaths = (given: string, root: string): string[] => {
  const path = given.replace(/\/+$/u, "");
  return [join(root, path), path];
};

const matching = (skills: DiscoveredSkill[], given: string, root: string): DiscoveredSkill[] => {
  for (const path of givenPaths(given, root)) {
    const byPath = skills.filter((skill) => skill.path === path);
    if (byPath.length > 0) return byPath;
  }
  const name = basename(given);
  return skills.filter((skill) => !skill.ambiguous && skill.name === name);
};

interface Found {
  skills: DiscoveredSkill[];
  root: string;
}

export type Listing<T extends Found> = T & { known: DiscoveredSkill[]; names: string[] };

// A shadowed plugin copy named by path alone becomes the discovery root, as a coordinate path does.
export const listSkills = <T extends Found>(names: string[], found: T): Listing<T> => {
  const { skills, root } = found;
  const named = (skill: DiscoveredSkill): boolean =>
    names.some((name) => givenPaths(name, root).includes(skill.path));
  const shadowed = skills.filter((skill) => skill.shadowed === true && named(skill));
  if (shadowed.length === 0) {
    const listed = skills.filter((skill) => skill.shadowed !== true);
    return { ...found, skills: listed, known: skills, names };
  }
  const { shadowed: _, ...alone } = shadowed[0]!;
  const onlyIt = names.every((name) => givenPaths(name, root).includes(alone.path));
  if (shadowed.length > 1 || !onlyIt) {
    fail(
      `${shadowed.map((skill) => escapeLine(skill.path)).join(", ")} must be added on its own, ` +
        "as the only skill in `nik add`.",
    );
  }
  return { ...found, skills: [alone], known: [alone], root: alone.path, names: [alone.path] };
};

const requireKnown = (
  source: string,
  names: string[],
  { skills, root }: Pick<AddSelection, "skills" | "root">,
): void => {
  const unknown = names.filter((name) => matching(skills, name, root).length === 0);
  if (unknown.length === 0) return;

  const shared = [
    ...new Set(
      unknown
        .map((name) => basename(name))
        .filter((name) => skills.some((skill) => skill.ambiguous && skill.name === name)),
    ),
  ];
  if (shared.length > 0) {
    const paths = skills
      .filter((skill) => skill.ambiguous && shared.includes(skill.name))
      .map((skill) => pathInRoot(root, skill.path));
    fail(
      `${shared.join(", ")} has more than one match. Pass a path:\n${paths.map((path) => `  ${path}`).join("\n")}`,
    );
  }

  const selectors = skills.map(selector);
  const guesses = [
    ...new Set(
      unknown.map((name) => nearest(name, selectors)).filter((guess) => guess !== undefined),
    ),
  ];
  fail(
    `${friendlySource(source)} has no skill${unknown.length === 1 ? "" : "s"} called ${unknown.join(", ")}.\n` +
      (guesses.length > 0
        ? `Did you mean ${guesses.map(skillName).join(", ")}?`
        : `Skills: ${selectors.map(skillName).join(", ")}`),
  );
};

const requireDistinct = (picked: DiscoveredSkill[]): void => {
  for (const [name, group] of Map.groupBy(picked, (skill) => skill.name)) {
    if (group.length > 1) {
      fail(
        `Cannot install two skills named ${name}: ${group.map((skill) => skill.path).join(" and ")}.\nPick one.`,
      );
    }
  }
};

export interface PickerRow {
  skill: DiscoveredSkill;
  held?: boolean;
  why?: string;
  mark?: string;
}

const HELD_GLYPH = p.unicodeOr("✓", "*");

const plainName = (skill: DiscoveredSkill): string =>
  skill.ambiguous ? `${skill.name}  ${skill.path}` : skill.name;

const coloredName = (skill: DiscoveredSkill): string =>
  skill.ambiguous ? `${skillName(skill.name)}  ${skill.path}` : skillName(skill.name);

const unmanagedMark = (
  skill: DiscoveredSkill,
  scope: Scope,
  agents: AgentId[],
): string | undefined => {
  const where = occupiedAgents(skill.name, scope).filter((agent) => agents.includes(agent));
  return where.length === 0 ? undefined : `unmanaged in ${where.join(", ")}`;
};

const offerableRow = (skill: DiscoveredSkill, scope: Scope, agents: AgentId[]): PickerRow => {
  const row: PickerRow = { skill };
  const mark = unmanagedMark(skill, scope, agents);
  if (mark !== undefined) row.mark = mark;
  return row;
};

export const skillOption = (
  row: PickerRow,
): { value: string; label: string; hint?: string; disabled?: boolean } => {
  const hint =
    row.why ?? row.mark ?? (row.held === true ? undefined : summarize(row.skill.description));
  const name = row.held === true ? plainName(row.skill) : coloredName(row.skill);
  const glyph =
    row.held === true
      ? unstruck(`  ${green(HELD_GLYPH)}`)
      : row.mark === undefined
        ? ""
        : `  ${softOrange(p.S_WARN)}`;
  return {
    value: selector(row.skill),
    label: `${name}${glyph}`,
    ...(hint !== undefined ? { hint } : {}),
    ...(row.held === true ? { disabled: true } : {}),
  };
};

const pickFrom = async (
  message: string,
  source: string,
  offered: PickerRow[],
): Promise<DiscoveredSkill[]> => {
  requireTTY("nik add needs to know which skills", COORDINATE_REMEDY);
  const picked = new Set(
    unwrap(
      await p.multiselect<string>({
        message: `${message} from ${friendlySource(source)}. ${plural(offered.length, "skill")}.`,
        options: offered.map(skillOption),
        required: false,
      }),
    ),
  );
  const chosen = offered.filter((row) => picked.has(selector(row.skill))).map((row) => row.skill);
  requireDistinct(chosen);
  return chosen;
};

const listHeld = (held: PickerRow[], skipped: (row: PickerRow) => string): void => {
  for (const row of held) {
    log.info(`${skillName(row.skill.name)}: ${row.why ?? skipped(row)}`);
  }
};

export interface Extension {
  skill: DiscoveredSkill;
  agents: AgentId[];
}

interface Picked {
  skills: DiscoveredSkill[];
  extend: Extension[];
  // Skills whose path copy was missing when picked: placing them must not replace what appeared since.
  restore: Set<string>;
  asked: boolean;
}

interface AddSelection {
  skills: DiscoveredSkill[];
  root: string;
  names: string[];
  lock: Lockfile;
  scope: Scope;
  agents: AgentId[];
  source: Source;
  rev: Revision;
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
  held: (skill: DiscoveredSkill) => Held | undefined,
): Promise<Shortfalls> => {
  const { skills, lock, scope, agents, source, rev } = selection;
  const shortfalls: Shortfalls = { approved: new Map(), changedMissing: new Set() };
  const candidates = skills.filter((skill) => {
    const entry = lock.skills[skill.name];
    return entry !== undefined && sameSkill(entry, { source: source.id, path: skill.path });
  });
  if (candidates.length === 0) return shortfalls;
  const pairs = await withSpinner(
    `Checking ${plural(candidates.length, "installed skill")} against ${source.display}`,
    () =>
      Promise.all(
        candidates.map(async (skill): Promise<[DiscoveredSkill, string]> => [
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

const extendRow = (skill: DiscoveredSkill, scope: Scope, missing: Shortfall): PickerRow => {
  if (missing.restore) return { skill, why: "missing" };
  const mark = unmanagedMark(skill, scope, missing.agents);
  return mark === undefined
    ? { skill, why: `not in ${missing.agents.join(", ")}` }
    : { skill, mark };
};

const recordedLocation = (entry: LockEntry): string =>
  escapeControl(
    entry.source.startsWith(LOCAL_PREFIX)
      ? join(coordinateFor(entry.source), entry.path)
      : [friendlySource(entry.source), entry.path].filter(Boolean).join("/"),
  );

const installedElsewhere = (entry: LockEntry, source: Source, path: string): string | undefined =>
  sameSkill(entry, { source: source.id, path }) ? undefined : recordedLocation(entry);

export const pickSkillsToAdd = async (selection: AddSelection): Promise<Picked> => {
  const { skills, names, lock, scope, agents, source, options } = selection;
  const held = (skill: DiscoveredSkill): Held | undefined => {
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
  const failHeld = (skill: DiscoveredSkill, { why, command }: Held): never =>
    fail(
      `${skill.name} is already ${why}.\nRun \`${command} ${skill.name}${scopeFlag(scope)}\` first.`,
    );
  const { approved: lacking, changedMissing } = await shortfallsByPath(selection, held);
  const complete = (skill: DiscoveredSkill): boolean => {
    const missing = lacking.get(skill.path);
    return missing !== undefined && shortfallEmpty(missing);
  };
  const alreadyIn = options.copyPath
    ? `already at ${options.copyPath}, skipped`
    : `already in ${agents.join(", ")}, skipped`;
  const skipComplete = (skill: DiscoveredSkill): void =>
    log.info(`${skillName(skill.name)}: ${alreadyIn}`);
  const split = (chosen: DiscoveredSkill[], asked: boolean): Picked => {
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

  if (names.length > 0) {
    requireKnown(source.id, names, selection);
    const requested = [...new Set(names.flatMap((name) => matching(skills, name, selection.root)))];
    requireDistinct(requested);
    for (const skill of requested) {
      const why = held(skill);
      if (why) failHeld(skill, why);
    }
    for (const skill of requested.filter(complete)) skipComplete(skill);
    return split(requested, false);
  }

  if (options.all) {
    const offered = skills.filter((skill) => held(skill) === undefined);
    requireDistinct(offered);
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

export const pickUpdates = async (updatable: UpdatableVerdict[]): Promise<string[]> => {
  requireTTY("nik update needs to know which skills", SELECTION_REMEDY);
  const groups = groupOptionsBySource(
    updatable,
    (verdict) => verdict.skill.source,
    groupLabel,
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
      echo: (picked) => (picked.length === 0 ? "none" : picked.map(skillName).join(", ")),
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
    fail(`Not recorded: ${unknown.join(", ")}\nRecorded: ${recorded.map(skillName).join(", ")}`);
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
      log.info(`${skillName(name)}: already ${REQUESTED_STATE[command]}`);
    }
  }
  return { names: requested.filter((name) => offered.includes(name)), asked: false };
};
