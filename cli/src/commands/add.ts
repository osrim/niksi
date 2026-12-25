import { applySkill, type Applied } from "../core/install/apply.ts";
import { addDestination } from "../core/install/destination.ts";
import { normalizeCopyPath } from "../core/install/path-copy.ts";
import { loadLock, type LoadedLockfile, type Lockfile } from "../core/install/lockfile.ts";
import { shortSkillsDir, type AgentId } from "../core/install/agents.ts";
import type { Scope } from "../core/paths.ts";
import { sourceViolation } from "../core/policy.ts";
import {
  PROJECT_CONFIG_NAME,
  readProjectConfig,
  type ProjectConfig,
} from "../core/project-config.ts";
import type { RunReport, SkillOutcome } from "../core/run-report.ts";
import {
  COMMIT_HASH,
  displayLabel,
  revisionLabel,
  UnknownRefError,
  type Labelled,
} from "../core/source/revision.ts";
import { checkScopeFlags, resolveScope, type ScopeOptions } from "../core/install/scope.ts";
import {
  describeAge,
  minReleaseAge,
  unixNow,
  waitsForCooldown,
} from "../core/source/release-age.ts";
import { insideProject, sourceForCoordinate, type Source } from "../core/source/index.ts";
import {
  openCoordinate,
  skillNamedAsRef,
  type ListedSkill,
  type Listing,
  type OpenedCoordinate,
} from "../core/source/listing.ts";
import {
  friendlySource,
  parseCoordinate,
  retypeFor,
  type Coordinate,
} from "../core/source/coordinate.ts";
import { RetypeError, usageError, USAGE_ERROR } from "../core/usage.ts";
import { readOtherScopeLock } from "../ui/deps.ts";
import { firstAddHint } from "../ui/first-add.ts";
import { confirm, land } from "../ui/flow.ts";
import { confirmWrite, type ReviewOptions } from "../ui/gate.ts";
import type { CommandHelp } from "../ui/help.ts";
import { pickSkillsToAdd, skillRows, type Extension } from "../ui/pick.ts";
import { createSpinner, fail, intro, outro } from "../ui/prompt.ts";
import { finishRun, printRecap } from "../ui/recap.ts";
import { selectTyped } from "../ui/refusal.ts";
import { findingsOf, joinAnd, type Plan } from "../ui/plan.ts";
import { logError, logSkillError, logWarn } from "../ui/report.ts";
import { reviewNewSkills, type ReviewedSkill, type ReviewResult } from "../ui/review.ts";
import { safe, tildify, type SafeText } from "../ui/style.ts";
import { nikCommand, shellWord } from "../core/shell-word.ts";
import {
  checkAgentFlag,
  chooseAgents,
  chooseScope,
  unaskedScope,
  refuseUnsafeSkillsDirs,
  ancestorCollisions,
  scopeCollisions,
  type Mode,
} from "../ui/destination.ts";
import { log } from "../ui/log.ts";
import { plural } from "../core/plural.ts";

export const help: CommandHelp = {
  description:
    "Fetch, review, and add skills. --copy writes directories instead of links. With --copy, --path <directory> writes skills below a project destination root. Do not combine --path with -g or --agent.",
  coordinate: [
    "owner/repo                        GitHub repository",
    "owner/repo/pdf                    named skill",
    "owner/repo/skills/pdf             skill path",
    "owner/repo@v1.2.0                 pinned ref",
    "https://github.com/o/r/tree/main  forge URL",
    "git@github.com:owner/repo.git     clone URL",
    "./skills/my-skill                 local directory",
  ].join("\n"),
  examples: [
    "$ nik add anthropics/skills",
    "$ nik add anthropics/skills --list",
    "$ nik add anthropics/skills/pdf -g",
    "$ nik add owner/repo@v1.2.0 --all -y",
    "$ nik add owner/repo/pdf --copy",
    "$ nik add owner/repo --all -y --copy --path ./custom-directory",
  ],
};

interface AddOptions extends ScopeOptions, ReviewOptions {
  all?: boolean;
  list?: boolean;
  agent?: string | string[];
  copy?: boolean;
  path?: string;
  minReleaseAge?: unknown;
}

const MODES = {
  link: {
    intro: "nik add",
    where: "Add where?",
    verb: "link",
    confirm: "Add",
    nothingToDo: "Nothing to add.",
  },
  copy: {
    intro: "nik add --copy",
    where: "Copy where?",
    verb: "copy",
    confirm: "Copy",
    nothingToDo: "Nothing to copy.",
  },
} as const;

export const run = async (
  coordinate: string,
  names: string[],
  options: AddOptions,
): Promise<void> => {
  if (options.list) return listSkills(coordinate, names, options);
  const copy = options.copy ?? false;
  const mode = MODES[copy ? "copy" : "link"];
  const early = await preflight(coordinate, options);
  intro(mode.intro);

  const { parsed } = early;
  if (parsed.skill) names = [parsed.skill, ...names];

  const source = sourceForCoordinate(parsed);
  const scope = await chooseAddScope(options, mode.where);
  const { minimumReleaseAge, policy } = early.config ?? (await readProjectConfig(scope));
  refuseSource(sourceViolation(policy, source.id));
  const opened = await openSource(source, parsed, coordinate, scope);
  if (!opened) return;
  if (!(await confirmOutsideProject(parsed, coordinate, scope, options))) {
    outro("Nothing added.");
    return;
  }

  const { agents, copyPath } = await chooseDestination(options, early.copyPath, scope, mode.verb);
  const cooldown = await cooldownLine(
    opened.listing,
    minReleaseAge(options.minReleaseAge, minimumReleaseAge),
  );
  const { listing, skills: requested } = selectTyped(opened.listing, names);

  const loaded = early.loaded ?? (await loadLock(scope));
  const picked = await pickSkillsToAdd({
    listing,
    requested,
    lock: loaded.lock,
    scope,
    agents,
    options: { all: options.all, copy, copyPath },
  });
  if (picked.skills.length === 0 && picked.extend.length === 0) {
    outro(mode.nothingToDo);
    return;
  }

  const context: AddContext = {
    listing,
    ref: opened.ref,
    scope,
    agents,
    copyPath,
    lock: loaded.lock,
    copy,
    restore: picked.restore,
  };
  const reviewed: ReviewResult =
    picked.skills.length > 0
      ? await reviewNewSkills({
          ...context,
          selected: picked.skills,
          other: await readOtherScopeLock(scope),
          options: { ...options, denyWarn: policy?.denyWarn },
        })
      : { approved: [], declined: [], blocked: [], broken: [] };
  const { approved } = reviewed;
  const retry = retryCommand({ coordinate, parsed, listing, scope, agents, options });
  const stopped = stoppedOutcomes(reviewed, retry);
  const report = addReport(scope, stopped, false);
  if (approved.length === 0 && picked.extend.length === 0) {
    printRecap(report);
    return;
  }

  const landing = [...approved, ...picked.extend].map((item) => item.skill.name);
  const proceed = await confirmWrite(
    `${mode.confirm} ${plural(landing.length, "skill")}?`,
    approved.map(({ skill, files, findings }) => ({ name: skill.name, files, findings })),
    {
      yes: options.yes,
      command: "add",
      plan: addPlan({ landing, approved, stopped, context, cooldown }),
      report,
    },
  );
  if (!proceed) {
    finishRun(report, "Nothing added.");
    return;
  }

  const fresh = approved
    .filter(({ skill }) => loaded.lock.skills[skill.name] === undefined)
    .map(({ skill, files }) => ({ name: skill.name, files }));
  const { outcomes, lockfileChanged } = await landSkills(
    [...approved, ...picked.extend],
    context,
    loaded,
  );
  const landed = new Set(outcomes.filter(({ kind }) => kind === "landed").map(({ name }) => name));
  const added = fresh.filter(({ name }) => landed.has(name));
  printRecap(
    addReport(scope, [...outcomes, ...stopped], lockfileChanged),
    await firstAddHint(added, agents),
  );
};

const LIST_CONFLICTS = [
  ["all", "--all"],
  ["yes", "--yes"],
  ["dangerousSkipCriticalApproval", "--dangerous-skip-critical-approval"],
  ["verbose", "--verbose"],
  ["agent", "--agent"],
  ["copy", "--copy"],
  ["path", "--path"],
  ["minReleaseAge", "--min-release-age"],
] as const;

const refuseListConflicts = (names: string[], options: AddOptions): void => {
  if (names.length > 0) throw usageError("Do not combine --list with skill names.");
  const conflict = LIST_CONFLICTS.find(([key]) => options[key] !== undefined);
  if (conflict) throw usageError(`Do not combine --list with ${conflict[1]}.`);
};

const listSkills = async (
  coordinate: string,
  names: string[],
  options: AddOptions,
): Promise<void> => {
  const parsed = parseCoordinateOrFail(coordinate);
  refuseListConflicts(parsed.skill ? [parsed.skill, ...names] : names, options);
  // The saved scope is for installs. The policy of the project that you are in applies here.
  const scope = resolveScope(options, () => undefined) ?? "project";
  const { policy } = await readProjectConfig(scope);
  intro("nik add --list");
  const source = sourceForCoordinate(parsed, { sshBatch: true });
  refuseSource(sourceViolation(policy, source.id));
  const opened = await openSource(source, parsed, coordinate, scope);
  if (!opened) return;
  log.message(skillRows(opened.listing.offered.map((skill) => ({ skill }))));
  outro(safe`Add skills with \`nik add ${shellWord(coordinate)} <skill>...\`.`);
};

interface PlanInput {
  landing: string[];
  approved: ReviewedSkill[];
  stopped: SkillOutcome[];
  context: AddContext;
  cooldown: SafeText | undefined;
}

const addPlan = ({ landing, approved, stopped, context, cooldown }: PlanInput): Plan => {
  const { scope, agents, copyPath } = context;
  return {
    count: landing.length,
    where: `to ${destinationOf(scope, agents, copyPath)}`,
    ...findingsOf(approved.map(({ skill, findings }) => ({ name: skill.name, findings }))),
    leftOut: stopped.flatMap((skill) =>
      skill.kind === "declined" || skill.kind === "blocked"
        ? [{ name: skill.name, reason: skill.kind }]
        : [],
    ),
    notDone: "not added",
    cooldown,
    collisions: copyPath ? [] : collisionsOf(landing, scope, agents),
  };
};

const collisionsOf = (names: string[], scope: Scope, agents: AgentId[]): SafeText[] => [
  ...(scope === "project" ? ancestorCollisions(names) : []),
  ...scopeCollisions(names, scope, agents),
];

const destinationOf = (scope: Scope, agents: AgentId[], copyPath: string | undefined): string => {
  if (copyPath === undefined) return joinAnd(agents.map((agent) => shortSkillsDir(scope, agent)));
  return copyPath === "." ? "the project root" : copyPath;
};

const addReport = (scope: Scope, skills: SkillOutcome[], lockfileChanged: boolean): RunReport => ({
  verb: "Added",
  scope,
  skills,
  lockfileChanged,
});

const landSkills = async (
  items: (ReviewedSkill | Extension)[],
  context: AddContext,
  loaded: LoadedLockfile,
): Promise<{ outcomes: SkillOutcome[]; lockfileChanged: boolean }> => {
  const outcomes: SkillOutcome[] = [];
  const { lockfileChanged } = await land({
    items,
    name: (item) => item.skill.name,
    apply: async (item) => {
      const { label, ...applied } =
        "files" in item ? await addSkill(item, context) : await extendSkill(item, context);
      const findings = "findings" in item ? item.findings : [];
      outcomes.push({ kind: "landed", name: item.skill.name, label, findings });
      return applied;
    },
    onError: (item, error) => {
      logSkillError(item.skill.name, error);
      outcomes.push({ kind: "failed", name: item.skill.name, error: (error as Error).message });
    },
    scope: context.scope,
    lock: loaded,
  });
  return { outcomes, lockfileChanged };
};

interface RetryContext {
  coordinate: string;
  parsed: Coordinate;
  listing: Listing;
  scope: Scope;
  agents: AgentId[];
  options: AddOptions;
}

const selects = (listing: Listing, typed: string, skill: ListedSkill): boolean => {
  const selection = listing.select([typed]);
  return selection.kind === "selected" && selection.skills.includes(skill);
};

// The command a person pastes into a terminal to review one blocked skill with this run's flags.
const retryCommand =
  ({ coordinate, parsed, listing, scope, agents, options }: RetryContext) =>
  (skill: ListedSkill): string => {
    const named = parsed.skill !== undefined && selects(listing, parsed.skill, skill);
    return nikCommand(`add ${shellWord(coordinate)}`, named ? [] : [skill.selector], [
      scope === "global" ? "-g" : "-p",
      ...(options.agent === undefined ? [] : ["--agent", agents.join(",")]),
      ...(options.copy ? ["--copy"] : []),
      ...(options.path === undefined ? [] : ["--path", shellWord(options.path)]),
    ]);
  };

const stoppedOutcomes = (
  { declined, blocked, broken }: ReviewResult,
  retry: (skill: ListedSkill) => string,
): SkillOutcome[] => [
  ...declined.map(({ skill, findings }) => ({
    kind: "declined" as const,
    name: skill.name,
    findings,
  })),
  ...blocked.map(({ skill, findings }) => ({
    kind: "blocked" as const,
    name: skill.name,
    findings,
    retry: retry(skill),
  })),
  ...broken.map(({ skill, error }) => ({
    kind: "failed" as const,
    name: skill.name,
    error: error.message,
  })),
];

const parseCoordinateOrFail = (raw: string): Coordinate => {
  const retype = retypeFor(raw);
  if (retype !== undefined) throw retype;
  try {
    return parseCoordinate(raw);
  } catch (e) {
    if ((e as Error).name === USAGE_ERROR) throw e;
    return fail((e as Error).message);
  }
};

const checkAddFlags = (options: AddOptions): void => {
  if (options.path !== undefined) {
    if (!options.copy) throw usageError("Pass --copy with --path.");
    if (options.global) throw usageError("Do not combine --path with --global.");
    if (options.agent !== undefined) throw usageError("Do not combine --path with --agent.");
  }
  checkScopeFlags(options);
  checkAgentFlag(options.agent);
};

const knownScope = (options: AddOptions): Promise<Scope | undefined> =>
  options.path === undefined ? unaskedScope(options) : Promise.resolve("project");

interface Preflight {
  parsed: Coordinate;
  copyPath?: string;
  config?: ProjectConfig;
  loaded?: LoadedLockfile;
}

const checkCopyPath = async (path: string | undefined): Promise<{ copyPath?: string }> => {
  if (path === undefined) return {};
  try {
    return { copyPath: await normalizeCopyPath(path) };
  } catch (e) {
    throw usageError((e as Error).message);
  }
};

// A scope picked at the prompt is known only after the frame opens.
const preflight = async (coordinate: string, options: AddOptions): Promise<Preflight> => {
  const parsed = parseCoordinateOrFail(coordinate);
  checkAddFlags(options);
  const copyPath = await checkCopyPath(options.path);
  const scope = await knownScope(options);
  if (scope === undefined) return { parsed, ...copyPath };
  return {
    parsed,
    ...copyPath,
    config: await readProjectConfig(scope),
    loaded: await loadLock(scope),
  };
};

const chooseAddScope = (options: AddOptions, where: string): Promise<Scope> =>
  options.path === undefined ? chooseScope(options, where) : Promise.resolve("project");

const refuseSource = (reason: string | undefined): void => {
  if (reason === undefined) return;
  logError(safe`${reason}`);
  fail(`Nothing added.\nAllow the source in ${PROJECT_CONFIG_NAME} to add skills from it.`);
};

interface Destination {
  agents: AgentId[];
  copyPath: string | undefined;
}

const chooseDestination = async (
  options: AddOptions,
  copyPath: string | undefined,
  scope: Scope,
  mode: Mode,
): Promise<Destination> => {
  if (copyPath !== undefined) return { agents: [], copyPath };
  const agents = await chooseAgents(options, scope, mode);
  await refuseUnsafeSkillsDirs(scope, agents);
  return { agents, copyPath: undefined };
};

const confirmOutsideProject = (
  parsed: Coordinate,
  coordinate: string,
  scope: Scope,
  options: AddOptions,
): Promise<boolean> => {
  if (
    options.copy ||
    parsed.kind !== "local" ||
    scope !== "project" ||
    insideProject(parsed.repo)
  ) {
    return Promise.resolve(true);
  }
  logWarn(
    safe`${tildify(parsed.repo)} is outside this project. niksi-lock.json will record a path that other machines cannot resolve.\nUse \`nik add --copy ${coordinate}\` to put the files in the project instead, or \`-g\` to install it for this machine only.`,
  );
  return confirm("Record it anyway?", {
    yes: options.yes,
    command: "add",
    initialValue: false,
  });
};

const shownLabel = (userRef: string | undefined, entry: Labelled): string =>
  userRef && !COMMIT_HASH.test(userRef) ? userRef : displayLabel(entry);

const cooldownLine = async (
  { source, rev }: Listing,
  days: number,
): Promise<SafeText | undefined> => {
  if (rev.track !== "auto") return undefined;
  const committedAt = await source.committedAt(rev);
  if (committedAt === undefined) return undefined;
  const age = unixNow() - committedAt;
  if (!waitsForCooldown(age, days)) return undefined;
  return safe`${displayLabel(rev)} is ${describeAge(age)}, inside the ${days}-day cooldown.`;
};

// `typed` without its @ref, when the source has a skill called that and no such ref.
const retypeRef = async (
  { message }: UnknownRefError,
  source: Source,
  coordinate: Coordinate,
  typed: string,
  scope: Scope,
): Promise<RetypeError | undefined> => {
  const [base, after] = [typed.trim(), `@${coordinate.ref}`];
  if (!base.endsWith(after)) return undefined;
  const skill = await skillNamedAsRef(source, coordinate, scope).catch(() => undefined);
  if (skill === undefined) return undefined;
  return new RetypeError(`${message} It has a skill called ${skill.name}:`, {
    coordinate: base.slice(0, -after.length),
    names: [skill.selector],
  });
};

const openSource = async (
  source: Source,
  coordinate: Coordinate,
  typed: string,
  scope: Scope,
): Promise<OpenedCoordinate | null> => {
  const local = coordinate.kind === "local";
  const spinner = createSpinner();
  spinner.start(safe`${local ? "Reading" : "Fetching"} ${source.display}`);
  let opened: OpenedCoordinate;
  try {
    opened = await openCoordinate(source, coordinate, scope);
  } catch (e) {
    if (e instanceof UnknownRefError) {
      const retype = await retypeRef(e, source, coordinate, typed, scope);
      spinner.clear();
      if (retype !== undefined) throw retype;
      return fail(e.message);
    }
    spinner.error(local ? "Cannot read that directory" : "Fetch failed");
    return fail((e as Error).message);
  }
  const { listing, ref } = opened;
  // A local source names its directory already.
  const dir = local ? "" : listing.root;
  const label = shownLabel(ref, listing.rev);
  spinner.stop(
    safe`${friendlySource(source.display)}${dir ? ` ${dir}/` : ""}${label ? ` @ ${label}` : ""}: ${plural(listing.offered.length, "skill")}`,
  );
  if (listing.offered.length === 0) {
    outro(dir ? safe`No SKILL.md found under ${dir}/.` : "No SKILL.md found.");
    return null;
  }
  return opened;
};

interface AddContext {
  listing: Listing;
  ref: string | undefined;
  scope: Scope;
  agents: AgentId[];
  copyPath: string | undefined;
  lock: Lockfile;
  copy: boolean;
  restore: Set<string>;
}

const addSkill = async (
  { skill, files, acceptedRules }: ReviewedSkill,
  context: AddContext,
): Promise<Applied & { label: string }> => {
  const { source, root, rev } = context.listing;
  const applied = await applySkill(
    {
      name: skill.name,
      source: source.id,
      path: skill.path,
      root,
      revision: rev,
      files: () => Promise.resolve(files),
      acceptedRules,
    },
    addDestination(context.lock.skills[skill.name], {
      ...context,
      restore: context.restore.has(skill.name),
    }),
  );
  return { ...applied, label: shownLabel(context.ref, rev) };
};

const extendSkill = async (
  { skill, agents }: Extension,
  context: AddContext,
): Promise<Applied & { label: string }> => {
  const { source, rev } = context.listing;
  const entry = context.lock.skills[skill.name]!;
  const applied = await applySkill(
    {
      name: skill.name,
      source: entry.source,
      path: entry.path,
      root: entry.root,
      revision: entry,
      integrity: entry.integrity,
      files: () => source.fetchFiles(rev.commit, skill.path),
    },
    addDestination(entry, { ...context, agents, restore: context.restore.has(skill.name) }),
  );
  return { ...applied, integrity: entry.integrity, label: revisionLabel(entry) };
};
