import { applySkill, type Applied } from "../core/install/apply.ts";
import { addDestination } from "../core/install/destination.ts";
import { normalizeCopyPath } from "../core/install/path-copy.ts";
import { pathInRoot, type DiscoveredSkill } from "../core/source/discover.ts";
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
  type Labelled,
  type Revision,
} from "../core/source/revision.ts";
import { checkScopeFlags, type ScopeOptions } from "../core/install/scope.ts";
import {
  describeAge,
  minReleaseAge,
  unixNow,
  waitsForCooldown,
} from "../core/source/release-age.ts";
import {
  insideProject,
  resolveCoordinate,
  scopeCoordinate,
  sourceForCoordinate,
  type ResolvedCoordinate,
  type Source,
} from "../core/source/index.ts";
import { parseCoordinate, type Coordinate } from "../core/source/coordinate.ts";
import { usageError, USAGE_ERROR } from "../core/usage.ts";
import { readOtherScopeLock } from "../ui/deps.ts";
import { confirm, land } from "../ui/flow.ts";
import { confirmWrite, type ReviewOptions } from "../ui/gate.ts";
import type { CommandHelp } from "../ui/help.ts";
import { listSkills, pickSkillsToAdd, type Extension } from "../ui/pick.ts";
import { createSpinner, fail, intro, outro } from "../ui/prompt.ts";
import { finishRun, printRecap } from "../ui/recap.ts";
import { findingsOf, joinAnd, type Plan } from "../ui/plan.ts";
import { logError, logSkillError, logWarn } from "../ui/report.ts";
import { reviewNewSkills, type ReviewedSkill, type ReviewResult } from "../ui/review.ts";
import { escapeLine, tildify } from "../ui/style.ts";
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
    "$ nik add anthropics/skills/pdf -g",
    "$ nik add owner/repo@v1.2.0 --all -y",
    "$ nik add owner/repo/pdf --copy",
    "$ nik add owner/repo --all -y --copy --path ./custom-directory",
  ],
};

interface AddOptions extends ScopeOptions, ReviewOptions {
  all?: boolean;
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
  const fetched = await resolveSource(source, parsed);
  if (!fetched) return;
  const { rev, ref } = fetched;
  if (!(await confirmOutsideProject(parsed, coordinate, scope, options))) {
    outro("Nothing added.");
    return;
  }

  const { agents, copyPath } = await chooseDestination(options, early.copyPath, scope, mode.verb);
  const cooldown = await cooldownLine(
    source,
    rev,
    minReleaseAge(options.minReleaseAge, minimumReleaseAge),
  );
  const listing = listSkills(names, scopeCoordinate(source, scope, fetched));

  const loaded = early.loaded ?? (await loadLock(scope));
  const picked = await pickSkillsToAdd({
    ...listing,
    lock: loaded.lock,
    scope,
    agents,
    rev,
    options: { all: options.all, copy, copyPath },
  });
  if (picked.skills.length === 0 && picked.extend.length === 0) {
    outro(picked.asked ? "Nothing selected." : mode.nothingToDo);
    return;
  }

  const context: AddContext = {
    source: listing.source,
    rev,
    ref,
    root: listing.root,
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
          skills: listing.known,
          selected: picked.skills,
          other: await readOtherScopeLock(scope),
          options: { ...options, denyWarn: policy?.denyWarn },
        })
      : { approved: [], declined: [], blocked: [] };
  const { approved } = reviewed;
  const retry = retryCommand({ coordinate, parsed, root: listing.root, scope, agents, options });
  const stopped = stoppedOutcomes(reviewed, retry);
  if (approved.length === 0 && picked.extend.length === 0) {
    printRecap(addReport(scope, stopped, false));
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
    },
  );
  if (!proceed) {
    finishRun(addReport(scope, stopped, false), "Nothing added.");
    return;
  }

  const { outcomes, lockfileChanged } = await landSkills(
    [...approved, ...picked.extend],
    context,
    loaded,
  );
  printRecap(addReport(scope, [...outcomes, ...stopped], lockfileChanged));
};

interface PlanInput {
  landing: string[];
  approved: ReviewedSkill[];
  stopped: SkillOutcome[];
  context: AddContext;
  cooldown: string | undefined;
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

const collisionsOf = (names: string[], scope: Scope, agents: AgentId[]): string[] => [
  ...(scope === "project" ? ancestorCollisions(names) : []),
  ...scopeCollisions(names, scope, agents),
];

const destinationOf = (scope: Scope, agents: AgentId[], copyPath: string | undefined): string => {
  if (copyPath === undefined) return joinAnd(agents.map((agent) => shortSkillsDir(scope, agent)));
  return copyPath === "." ? "the project root" : escapeLine(copyPath);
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
  root: string;
  scope: Scope;
  agents: AgentId[];
  options: AddOptions;
}

// The command a person pastes into a terminal to review one blocked skill with this run's flags.
const retryCommand =
  ({ coordinate, parsed, root, scope, agents, options }: RetryContext) =>
  (skill: DiscoveredSkill): string => {
    const selected = pathInRoot(root, skill.path);
    const named =
      parsed.skill !== undefined && [skill.name, skill.path, selected].includes(parsed.skill);
    return nikCommand(
      `add ${shellWord(coordinate)}`,
      named ? [] : [skill.ambiguous ? selected : skill.name],
      [
        scope === "global" ? "-g" : "-p",
        ...(options.agent === undefined ? [] : ["--agent", agents.join(",")]),
        ...(options.copy ? ["--copy"] : []),
        ...(options.path === undefined ? [] : ["--path", shellWord(options.path)]),
      ],
    );
  };

const stoppedOutcomes = (
  { declined, blocked }: ReviewResult,
  retry: (skill: DiscoveredSkill) => string,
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
];

const parseCoordinateOrFail = (raw: string): Coordinate => {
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
  logError(reason);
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
    `${tildify(parsed.repo)} is outside this project. niksi-lock.json will record a path that other machines cannot resolve.\nUse \`nik add --copy ${coordinate}\` to put the files in the project instead, or \`-g\` to install it for this machine only.`,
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
  source: Source,
  rev: Revision,
  days: number,
): Promise<string | undefined> => {
  if (rev.track !== "auto") return undefined;
  const committedAt = await source.committedAt(rev);
  if (committedAt === undefined) return undefined;
  const age = unixNow() - committedAt;
  if (!waitsForCooldown(age, days)) return undefined;
  return `${displayLabel(rev)} is ${describeAge(age)}, inside the ${days}-day cooldown.`;
};

interface Fetched {
  rev: Revision;
  ref: string | undefined;
  skills: DiscoveredSkill[];
  root: string;
}

const resolveSource = async (source: Source, coordinate: Coordinate): Promise<Fetched | null> => {
  const spinner = createSpinner();
  spinner.start(
    coordinate.kind === "local" ? `Reading ${source.display}` : `Fetching ${source.display}`,
  );
  let found: ResolvedCoordinate;
  try {
    found = await resolveCoordinate(source, coordinate);
    const where = found.dir ? ` ${found.dir}/` : "";
    const label = shownLabel(found.ref, found.rev);
    const at = label ? ` @ ${label}` : "";
    const listed = found.skills.filter((skill) => skill.shadowed !== true).length;
    spinner.stop(`${source.display}${where}${at}: ${plural(listed, "skill")}`);
  } catch (e) {
    spinner.error(coordinate.kind === "local" ? "Cannot read that directory" : "Fetch failed");
    return fail((e as Error).message);
  }
  const { rev, ref, skills, dir } = found;
  if (skills.length === 0) {
    outro(dir ? `No SKILL.md found under ${dir}/.` : "No SKILL.md found.");
    return null;
  }
  return { rev, ref, skills, root: dir };
};

interface AddContext {
  source: Source;
  rev: Revision;
  ref: string | undefined;
  root: string;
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
  const applied = await applySkill(
    {
      name: skill.name,
      source: context.source.id,
      path: skill.path,
      root: context.root,
      revision: context.rev,
      files: () => Promise.resolve(files),
      acceptedRules,
    },
    addDestination(context.lock.skills[skill.name], {
      ...context,
      restore: context.restore.has(skill.name),
    }),
  );
  return { ...applied, label: shownLabel(context.ref, context.rev) };
};

const extendSkill = async (
  { skill, agents }: Extension,
  context: AddContext,
): Promise<Applied & { label: string }> => {
  const entry = context.lock.skills[skill.name]!;
  const applied = await applySkill(
    {
      name: skill.name,
      source: entry.source,
      path: entry.path,
      root: entry.root,
      revision: entry,
      integrity: entry.integrity,
      files: () => context.source.fetchFiles(context.rev.commit, skill.path),
    },
    addDestination(entry, { ...context, agents, restore: context.restore.has(skill.name) }),
  );
  // The recap groups skills by revision, so a local entry's integrity is no label here.
  const label = entry.pinnedAs ?? entry.tag ?? (entry.commit ?? "").slice(0, 8);
  return { ...applied, integrity: entry.integrity, label };
};
