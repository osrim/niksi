import { S_WARN } from "@clack/prompts";
import { skillPath } from "../core/install/link.ts";
import { loadLock, type LockEntry, type Lockfile } from "../core/install/lockfile.ts";
import {
  installedSkills,
  locationAgents,
  locationDisplayPath,
  locationPresent,
  modifiedSkills,
  locationsOf,
  type Location,
} from "../core/install/destination.ts";
import type { Scope } from "../core/paths.ts";
import { friendlySource } from "../core/source/coordinate.ts";
import { displayLabel } from "../core/source/revision.ts";
import { resolveScope, scopeFlag, type ScopeOptions } from "../core/install/scope.ts";
import type { CommandHelp } from "../ui/help.ts";
import { intro, outro, noteInFrame } from "../ui/prompt.ts";
import { logInfo, logWarn } from "../ui/report.ts";
import { emptyScopeMessage } from "../ui/status.ts";
import {
  bold,
  dim,
  joinText,
  pad,
  safe,
  skillName,
  softOrange,
  tildify,
  widthOf,
  type Printable,
  type SafeText,
} from "../ui/style.ts";
import { plural } from "../core/plural.ts";
import { log } from "../ui/log.ts";

export const help: CommandHelp = {
  description:
    "Show revisions, agents, missing installs, and skills that differ from the lockfile.",
  examples: ["$ nik list", "$ nik list -g", "$ nik ls --json"],
};

interface ListOptions extends ScopeOptions {
  json?: boolean;
}

interface ListRow {
  name: string;
  entry: LockEntry;
  location: Location;
  modified: boolean;
  disabled: boolean;
}

type SkillState = "installed" | "missing" | "modified" | "disabled";

const stateOf = (row: ListRow): SkillState => {
  if (row.disabled) return "disabled";
  if (!locationPresent(row.location)) return "missing";
  return row.modified ? "modified" : "installed";
};

const isMissing = (row: ListRow): boolean => stateOf(row) === "missing";

export const run = async (options: ListOptions): Promise<void> => {
  if (options.json) return runJson(options);

  const scope = resolveScope(options, noteInFrame) ?? "project";
  const { file, lock } = await loadLock(scope);
  intro("nik list");
  if (Object.keys(lock.skills).length === 0) {
    outro(await emptyScopeMessage(scope));
    return;
  }

  const rows = await buildRows(lock, scope);

  log.step(safe`Installed skills (${tildify(file)})`);
  printRows(rows);
  reportMissing(rows, scope);
  reportModifiedRows(rows, scope);
  outro(summaryLine(rows, scope));
};

const buildRows = async (lock: Lockfile, scope: Scope): Promise<ListRow[]> => {
  const skills = installedSkills(lock);
  const locations = await locationsOf(skills, scope);
  const modified = await modifiedSkills(skills, scope);
  return skills.map(({ name, ...entry }) => ({
    name,
    entry,
    location: locations.get(name)!,
    modified: modified.has(name),
    disabled: entry.disabled === true,
  }));
};

const locationText = (row: ListRow): Printable => {
  if (row.disabled) return dim("disabled");
  const where = locationDisplayPath(row.name, row.location);
  if (!locationPresent(row.location)) {
    return row.location.kind === "path-copy"
      ? safe`${where} ${dim("copy")} ${dim("(missing)")}`
      : dim("missing");
  }
  return row.location.kind === "link" ? where : safe`${where} ${dim("copy")}`;
};

const nameLabel = (row: ListRow): SafeText =>
  row.modified ? safe`${skillName(row.name)} ${softOrange(S_WARN)}` : skillName(row.name);

const printRows = (rows: ListRow[]): void => {
  const nameWidth = Math.max(...rows.map((row) => widthOf(nameLabel(row))));
  const revWidth = Math.max(...rows.map((row) => widthOf(displayLabel(row.entry))));

  for (const [source, items] of Map.groupBy(rows, (row) => row.entry.source)) {
    log.message([
      bold(friendlySource(source)),
      ...items.map((row) => {
        const cells = [
          pad(nameLabel(row), nameWidth),
          pad(displayLabel(row.entry), revWidth),
          locationText(row),
        ];
        return safe`  ${joinText(cells, "  ")}`;
      }),
    ]);
  }
};

const reportMissing = (rows: ListRow[], scope: Scope): void => {
  const missing = rows.filter(isMissing);
  if (missing.length === 0) return;
  log.info(
    safe`${missing.length} missing: ${joinText(missing.map((row) => skillName(row.name)))}\nRun \`nik install${scopeFlag(scope)}\`.`,
  );
};

const differ = (count: number): string =>
  `${count === 1 ? "differs" : "differ"} from niksi-lock.json`;

// The lockfile can be what changed, as after a pull, so this never says that the files did.
const reportModifiedRows = (rows: ListRow[], scope: Scope): void => {
  const names = rows.filter((row) => row.modified).map((row) => skillName(row.name));
  if (names.length === 0) return;
  logWarn(
    safe`${plural(names.length, "skill")} ${differ(names.length)}: ${joinText(names)}\nRun ${dim(`nik install${scopeFlag(scope)}`)} to match the lockfile. It asks before it replaces your edits.`,
  );
};

const summaryLine = (rows: ListRow[], scope: Scope): string => {
  const missing = rows.filter(isMissing).length;
  const disabled = rows.filter((row) => row.disabled).length;
  const modified = rows.filter((row) => row.modified).length;
  const notes = [
    ...(missing > 0 ? [`${missing} missing`] : []),
    ...(disabled > 0 ? [`${disabled} disabled`] : []),
    ...(modified > 0 ? [`${modified} ${differ(modified)}`] : []),
  ];
  const verb = missing > 0 || disabled > 0 ? "recorded" : "installed";
  return notes.length > 0
    ? `${plural(rows.length, "skill")} ${verb} (${scope}); ${notes.join(", ")}.`
    : `${plural(rows.length, "skill")} installed (${scope}).`;
};

const runJson = async (options: ListOptions): Promise<void> => {
  const scope = resolveScope(options, logInfo) ?? "project";
  const { file, lock } = await loadLock(scope);
  const rows = await buildRows(lock, scope);
  console.log(
    JSON.stringify(
      {
        scope,
        lockfile: file,
        skills: rows.map((row) => {
          const agents = row.disabled ? [] : locationAgents(row.location);
          return Object.assign({ name: row.name }, row.entry, {
            state: stateOf(row),
            modified: row.modified,
            agents,
            links: agents.map((agent) => skillPath(row.name, scope, agent)),
          });
        }),
      },
      null,
      2,
    ),
  );
};
