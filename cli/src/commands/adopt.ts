import { relative } from "node:path";
import { adoptSkill, type AdoptPlan } from "../core/install/adopt.ts";
import { loadLock, type LoadedLockfile, type Lockfile } from "../core/install/lockfile.ts";
import { resolveScope, type ScopeOptions } from "../core/install/scope.ts";
import {
  findUnmanaged,
  type SkippedSkill,
  type UnmanagedSkill,
} from "../core/install/unmanaged.ts";
import { tildify, type Scope } from "../core/paths.ts";
import { sourceViolation } from "../core/policy.ts";
import {
  PROJECT_CONFIG_NAME,
  readProjectConfig,
  type ProjectPolicy,
} from "../core/project-config.ts";
import type { RunReport, SkillOutcome } from "../core/run-report.ts";
import type { SkillFile } from "../core/skill/files.ts";
import { addTarget, type AddTarget } from "../core/source/add-target.ts";
import { parseSource } from "../core/source/coordinate.ts";
import { GitSource } from "../core/source/git-source.ts";
import {
  localAnchor,
  sourceForCoordinate,
  type Anchored,
  type Source,
} from "../core/source/index.ts";
import { matchSkill, type Match } from "../core/source/match.ts";
import {
  ghSkillHint,
  readSkillsLock,
  skillsLockHint,
  type SkillsLock,
  type UpstreamHint,
} from "../core/source/provenance.ts";
import { displayLabel, type Revision } from "../core/source/revision.ts";
import { usageError, USAGE_ERROR } from "../core/usage.ts";
import { land } from "../ui/flow.ts";
import { reviewDecisions } from "../ui/decisions.ts";
import { confirmWrite, reviewSkills, type ApprovedReview, type ReviewOptions } from "../ui/gate.ts";
import type { CommandHelp } from "../ui/help.ts";
import { askMultiselect, fail, intro, requireTTY, noteInFrame, withSpinner } from "../ui/prompt.ts";
import { findingsOf } from "../ui/plan.ts";
import { finishRun, printRecap } from "../ui/recap.ts";
import { logError, logSkillError, logWarn } from "../ui/report.ts";
import { friendlySource } from "../ui/status.ts";
import {
  bold,
  dim,
  joinText,
  pad,
  safe,
  skillName,
  widthOf,
  holdsControl,
  type SafeText,
} from "../ui/style.ts";
import { nikCommand, shellWord } from "../core/shell-word.ts";
import { plural } from "../core/plural.ts";
import { log } from "../ui/log.ts";

export const help: CommandHelp = {
  description:
    "Record skills that are already in agent skills directories, such as skills from gh skill, npx skills, or a manual copy. Each skill is scanned and shown before niksi-lock.json records it. --source <coordinate> matches the skills against one source.",
  examples: [
    "$ nik adopt",
    "$ nik adopt pdf --source anthropics/skills",
    "$ nik adopt --all -g -y",
  ],
};

interface AdoptOptions extends ScopeOptions, ReviewOptions {
  all?: boolean;
  source?: string | string[];
}

interface Resolved {
  skill: UnmanagedSkill;
  source: string;
  path: string;
  root?: string | undefined;
  revision: Revision;
  files: SkillFile[];
  integrity: string;
  matched: boolean;
  note: string;
  // Set when the skill stays local because `npx skills` rewrote its name.
  renamed?: Renamed;
}

interface Renamed {
  from: string;
  target: AddTarget;
}

const SOURCE_REMEDY = "Pass the source alone: owner/repo, a Git URL, or a local path.";

const POLICY_REMEDY = `Allow the source in ${PROJECT_CONFIG_NAME} to adopt skills from it.`;

const sourceOption = (raw: string | string[] | undefined): Source | undefined => {
  if (raw === undefined) return undefined;
  if (Array.isArray(raw)) throw usageError("Pass --source once.");
  try {
    return sourceForCoordinate(parseSource(raw, SOURCE_REMEDY));
  } catch (e) {
    if ((e as Error).name === USAGE_ERROR) throw e;
    return fail((e as Error).message);
  }
};

export const run = async (names: string[], options: AdoptOptions): Promise<void> => {
  const scope = resolveScope(options, noteInFrame) ?? "project";
  const from = sourceOption(options.source);
  const { policy } = await readProjectConfig(scope);
  const loaded = await loadLock(scope);
  intro("nik adopt");
  refuseSource(from, policy);
  const { skills, skipped } = await findUnmanaged(scope, loaded.lock);
  const report: RunReport = {
    verb: "Adopted",
    scope,
    skills: reportSkipped(skipped, names),
    lockfileChanged: false,
  };
  const selected = await selectSkills(names, { skills, skipped, lock: loaded.lock }, options);
  if (selected.length === 0) {
    finishRun(report, "Nothing to adopt.");
    return;
  }

  const resolved = await resolveAll(
    selected,
    {
      scope,
      from,
      policy,
      yes: options.yes === true,
      taken: new Set(
        [...skills, ...skipped].map(({ name }) => name).concat(Object.keys(loaded.lock.skills)),
      ),
    },
    report,
  );
  if (resolved.length === 0) {
    printRecap(report);
    return;
  }
  preview(resolved, loaded.file);
  const reviews = await reviewSkills(
    resolved.map((item) => Object.assign({ name: item.skill.name }, item)),
    { ...options, denyWarn: policy?.denyWarn },
    reviewDecisions("Record"),
  );
  const approved = reviews.filter((review) => review.outcome === "approved");
  const stopped = reviews.filter((review) => review.outcome !== "approved");
  const retry = retryCommand(scope, options.source);
  for (const { item, outcome, findings } of stopped) {
    const { name } = item;
    report.skills.push(
      outcome === "blocked"
        ? { kind: "blocked", name, findings, retry: retry(name) }
        : { kind: "declined", name, findings },
    );
  }
  if (approved.length === 0) {
    printRecap(report);
    return;
  }
  const reviewed = approved.map(({ item: { name, files }, findings }) => ({
    name,
    files,
    findings,
  }));
  const proceed = await confirmWrite(`Adopt ${plural(approved.length, "skill")}?`, reviewed, {
    yes: options.yes,
    command: "adopt",
    plan: {
      count: approved.length,
      where: `to record in ${shown(loaded.file)}`,
      ...findingsOf(reviewed),
      leftOut: stopped.map(({ item: { name }, outcome }) => ({ name, reason: outcome })),
      notDone: "not adopted",
    },
    report,
  });
  if (!proceed) {
    finishRun(report, "Nothing adopted.");
    return;
  }
  await landAdopted(approved, loaded, report);
  printRecap(report);
};

const landAdopted = async (
  approved: ApprovedReview<Resolved>[],
  loaded: LoadedLockfile,
  report: RunReport,
): Promise<void> => {
  const { lockfileChanged } = await land({
    items: approved,
    name: ({ item }) => item.skill.name,
    apply: async (review) => {
      const { item, findings } = review;
      await adoptSkill(planOf(review), report.scope, loaded.lock);
      report.skills.push({
        kind: "landed",
        name: item.skill.name,
        label: item.matched ? displayLabel(item.revision) : "",
        findings,
      });
      return {};
    },
    onError: ({ item }, error) => {
      logSkillError(item.skill.name, error);
      report.skills.push({ kind: "failed", name: item.skill.name, error: errorText(error) });
    },
    scope: report.scope,
    lock: loaded,
  });
  report.lockfileChanged = lockfileChanged;
};

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// The command a person pastes into a terminal to review one blocked skill with this run's flags.
const retryCommand =
  (scope: Scope, source: string | string[] | undefined) =>
  (name: string): string =>
    nikCommand(
      "adopt",
      [name],
      [
        scope === "global" ? "-g" : "-p",
        ...(typeof source === "string" ? ["--source", shellWord(source)] : []),
      ],
    );

const refuseSource = (from: Source | undefined, policy: ProjectPolicy | undefined): void => {
  const reason = from && sourceViolation(policy, from.id);
  if (reason === undefined) return;
  logError(safe`${reason}`);
  fail(`Nothing adopted.\n${POLICY_REMEDY}`);
};

const upstreamSkillMd = (item: Resolved): { skillMd?: Buffer } => {
  const skillMd = item.files.find((file) => file.path === "SKILL.md");
  return item.matched && skillMd ? { skillMd: skillMd.content } : {};
};

const planOf = ({ item, acceptedRules }: ApprovedReview<Resolved>): AdoptPlan => ({
  name: item.skill.name,
  source: item.source,
  path: item.path,
  root: item.root,
  revision: item.revision,
  integrity: item.integrity,
  agents: item.skill.agents,
  dirs: item.skill.dirs,
  scannedIntegrity: item.skill.integrity,
  ...upstreamSkillMd(item),
  acceptedRules,
});

const shown = (path: string): string => {
  const rel = relative(process.cwd(), path);
  return rel.startsWith("..") ? tildify(path) : rel;
};

// A skill the user named counts as failed. The others only get their warning.
const reportSkipped = (skipped: SkippedSkill[], names: string[]): SkillOutcome[] => {
  const outcomes: SkillOutcome[] = [];
  for (const { name, reason, paths, target } of skipped) {
    if (names.length > 0 && !names.includes(name)) continue;
    // The recap shows the first line of an error, so a path in it must not hold a newline.
    const error = reason === "differ" ? "copies differ" : String(safe`links to ${shown(target!)}`);
    if (reason === "differ") {
      logWarn(
        safe`${skillName(name)}: ${error}: ${paths.map(shown).join(", ")}\nKeep one copy, then run \`nik adopt\` again.`,
      );
    } else {
      logWarn(
        safe`${skillName(name)}: ${shown(paths[0]!)} ${error}\nTo record it, delete the link and run \`nik add ${shown(target!)}\`.`,
      );
    }
    if (names.includes(name)) outcomes.push({ kind: "failed", name, error });
  }
  return outcomes;
};

interface Found {
  skills: UnmanagedSkill[];
  skipped: SkippedSkill[];
  lock: Lockfile;
}

const selectSkills = async (
  names: string[],
  { skills, skipped, lock }: Found,
  options: AdoptOptions,
): Promise<UnmanagedSkill[]> => {
  if (names.length > 0) {
    for (const name of names) {
      if (lock.skills[name] !== undefined) log.info(safe`${skillName(name)}: already recorded`);
    }
    const known = (name: string): boolean =>
      lock.skills[name] !== undefined ||
      [...skills, ...skipped].some((skill) => skill.name === name);
    const unknown = names.filter((name) => !known(name));
    if (unknown.length > 0) {
      const found =
        skills.length === 0 ? "none" : joinText(skills.map((skill) => skillName(skill.name)));
      fail(safe`No unmanaged skill named ${unknown.join(", ")}\nUnmanaged skills: ${found}`);
    }
    return skills.filter((skill) => names.includes(skill.name));
  }
  if (options.all || skills.length === 0) return skills;
  requireTTY("nik adopt needs to know which skills", "Pass skill names or --all.");
  const picked = await askMultiselect({
    message: "Select skills to adopt",
    options: skills.map((skill) => ({
      value: skill.name,
      label: skillName(skill.name),
      hint: skill.agents.join(", "),
    })),
    noun: "skill",
    required: true,
  });
  return skills.filter((skill) => picked.includes(skill.name));
};

const asLocal = (skill: UnmanagedSkill, scope: Scope, note: string): Resolved => {
  const anchor = localAnchor(skill.dirs[0]!, scope);
  const outside = scope === "project" && anchor.dir === "/";
  return {
    skill,
    source: anchor.id,
    path: anchor.root,
    root: anchor.root,
    revision: { track: "auto" },
    files: skill.files,
    integrity: skill.integrity,
    matched: false,
    note: outside ? `${note}, path outside the project` : note,
  };
};

const matchedNote = (hint: UpstreamHint | undefined, rewrite: boolean): string =>
  [...(hint ? [`from ${hint.via}`] : []), ...(rewrite ? ["drops gh skill metadata"] : [])].join(
    ", ",
  );

const asMatched = (
  skill: UnmanagedSkill,
  anchored: Anchored,
  match: Match,
  hint: UpstreamHint | undefined,
): Resolved => ({
  skill,
  source: anchored.source.id,
  path: [anchored.root, match.path].filter(Boolean).join("/"),
  root: anchored.root || undefined,
  revision: match.revision,
  files: match.files,
  integrity: match.integrity,
  matched: true,
  note: matchedNote(hint, match.integrity !== skill.integrity),
});

interface Resolving {
  scope: Scope;
  from: Source | undefined;
  policy: ProjectPolicy | undefined;
  yes: boolean;
  // Skill names that `nik add` cannot install under in this scope.
  taken: Set<string>;
}

const resolveOne = async (
  skill: UnmanagedSkill,
  { scope, from, policy }: Resolving,
  hints: Map<string, UpstreamHint>,
): Promise<Resolved> => {
  const hint = from ? undefined : (ghSkillHint(skill.files) ?? skillsLockHint(hints, skill));
  // A hint comes from a file on disk, so its ssh clone must not stop at a prompt.
  const source = from ?? (hint ? new GitSource(hint.source, { sshBatch: true }) : undefined);
  if (!source) return asLocal(skill, scope, "no known source");
  const refused = sourceViolation(policy, source.id);
  if (refused !== undefined) throw new Error(String(safe`${refused}\n${POLICY_REMEDY}`));
  const match = await matchSkill(source, { name: skill.name, files: skill.files, ...hint });
  if (!match) {
    const local = asLocal(skill, scope, `no match in ${friendlySource(source.display)}`);
    if (hint?.renamedFrom === undefined) return local;
    const firstName = hint.renamedFrom;
    const target = await addTarget(source, { ...hint, name: firstName }, scope).catch(
      (): AddTarget => ({ coordinate: hint.source }),
    );
    return { ...local, renamed: { from: firstName, target } };
  }
  return asMatched(skill, source.forScope(scope), match, hint);
};

const NO_UPDATES = "A skill recorded without its source gets no updates.";

const renamedRemedy = ({ from, target }: Renamed, { scope, taken }: Resolving): SafeText => {
  const { coordinate, skill } = target;
  const known = skill !== undefined && !holdsControl(skill.selector) ? skill : undefined;
  const command = nikCommand(`add ${shellWord(coordinate)}`, known ? [known.selector] : [], [
    scope === "global" ? "-g" : "-p",
  ]);
  if (known === undefined)
    return safe`To get updates, run \`${command}\` and pick ${from} if it is listed.`;
  return taken.has(known.name)
    ? safe`A skill named ${known.name} is already here. To get updates, remove that one, then run \`${command}\`.`
    : safe`To get updates, add ${known.name} from its source: \`${command}\`.`;
};

const warnRenamed = (resolved: Resolved[], resolving: Resolving): void => {
  for (const { skill, renamed } of resolved) {
    if (!renamed) continue;
    logWarn(
      safe`${skillName(skill.name)}: npx skills renamed it from ${renamed.from}, so it does not match its source\n${NO_UPDATES} ${renamedRemedy(renamed, resolving)}`,
    );
  }
};

const resolveAll = async (
  skills: UnmanagedSkill[],
  resolving: Resolving,
  report: RunReport,
): Promise<Resolved[]> => {
  const { scope, from, yes } = resolving;
  const { hints, problem }: SkillsLock = from ? { hints: new Map() } : await readSkillsLock(scope);
  if (problem !== undefined) {
    const remedy = yes ? "" : " To name it, cancel and run again with `--source owner/repo`.";
    logWarn(safe`${problem}\n${NO_UPDATES}${remedy}`);
  }
  const failed: Array<[string, unknown]> = [];
  const resolved = await withSpinner(
    `Matching ${plural(skills.length, "skill")} with their sources`,
    async () => {
      const found: Resolved[] = [];
      for (const skill of skills) {
        try {
          found.push(await resolveOne(skill, resolving, hints));
        } catch (e) {
          failed.push([skill.name, e]);
        }
      }
      return found;
    },
    (found) => {
      const matched = found.filter((item) => item.matched).length;
      return `${matched} matched a source, ${found.length - matched} local`;
    },
  );
  for (const [name, error] of failed) {
    logSkillError(name, error);
    report.skills.push({ kind: "failed", name, error: errorText(error) });
  }
  warnRenamed(resolved, resolving);
  return resolved;
};

const preview = (resolved: Resolved[], file: string): void => {
  const label = (item: Resolved): string =>
    displayLabel({ ...item.revision, integrity: item.integrity });
  const nameWidth = Math.max(...resolved.map((item) => widthOf(item.skill.name)));
  const labelWidth = Math.max(...resolved.map((item) => widthOf(label(item))));
  log.step(safe`Skills to record in ${tildify(file)}`);
  for (const [source, items] of Map.groupBy(resolved, (item) => item.source)) {
    log.message([
      bold(friendlySource(source)),
      ...items.map((item) => {
        const cells = [
          pad(skillName(item.skill.name), nameWidth),
          pad(label(item), labelWidth),
          item.skill.agents.join(", "),
          ...(item.note ? [dim(item.note)] : []),
        ];
        return safe`  ${joinText(cells, "  ")}`;
      }),
    ]);
  }
};
