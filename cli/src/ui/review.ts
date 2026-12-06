import type { Lockfile } from "../core/install/lockfile.ts";
import { criticalRules, type Finding } from "../core/scan/index.ts";
import type { AgentId } from "../core/install/agents.ts";
import type { Scope } from "../core/paths.ts";
import { missingDeps, type MissingDep } from "../core/skill/deps.ts";
import type { DiscoveredSkill } from "../core/source/discover.ts";
import type { Source } from "../core/source/index.ts";
import type { Revision } from "../core/source/revision.ts";
import { reviewDecisions, type Decisions, type DependencyOffer } from "./decisions.ts";
import {
  reportNotInstalled,
  reportRecordedElsewhere,
  warnMentions,
  type OtherScopeLock,
} from "./deps.ts";
import { fetchSkillFiles, type SkillFiles } from "./flow.ts";
import { reviewSkills, type ReviewOptions } from "./gate.ts";
import { isInteractive } from "./prompt.ts";
import { logSourceCaution } from "./report.ts";
import { escapeLine, summarize } from "./style.ts";

export interface ReviewRequest {
  source: Source;
  rev: Revision;
  root: string;
  skills: DiscoveredSkill[];
  selected: DiscoveredSkill[];
  lock: Lockfile;
  other: OtherScopeLock;
  scope: Scope;
  agents: AgentId[];
  copy?: boolean;
  copyPath?: string | undefined;
  options: ReviewOptions;
}

export interface ReviewedSkill extends SkillFiles {
  acceptedRules: string[];
  findings: Finding[];
}

export interface StoppedSkill {
  skill: DiscoveredSkill;
  findings: Finding[];
}

export interface ReviewResult {
  approved: ReviewedSkill[];
  declined: StoppedSkill[];
  blocked: StoppedSkill[];
}

const reviewBatch = async (
  request: ReviewRequest,
  batch: DiscoveredSkill[],
  decisions: Decisions,
  result: ReviewResult,
): Promise<number> => {
  const fetched = await fetchSkillFiles(request.source, request.rev.commit, batch);
  const review = await reviewSkills(
    fetched.map(({ skill, files }) => ({
      name: skill.name,
      files,
      warnings: skill.warnings ?? [],
      skill,
    })),
    request.options,
    decisions,
  );
  const findingsOf = (name: string): Finding[] => review.findings.get(name) ?? [];
  result.approved.push(
    ...review.approved.map(({ name, skill, files }) => {
      const findings = findingsOf(name);
      return { skill, files, acceptedRules: criticalRules(findings), findings };
    }),
  );
  result.declined.push(
    ...review.declined.map(({ name, skill }) => ({ skill, findings: findingsOf(name) })),
  );
  result.blocked.push(
    ...review.blocked.map(({ name, skill }) => ({ skill, findings: findingsOf(name) })),
  );
  return review.approved.length;
};

const refersTo = (dep: MissingDep, skill: DiscoveredSkill): boolean =>
  dep.path === undefined ? skill.name === dep.name && !skill.shadowed : skill.path === dep.path;

const offerFor = (request: ReviewRequest, dep: MissingDep): DependencyOffer => {
  const skill = request.skills.find((candidate) => refersTo(dep, candidate))!;
  return {
    name: dep.name,
    hint: summarize(skill.description) ?? `mentioned by ${escapeLine(dep.from)}`,
  };
};

const expandDependencies = async (
  request: ReviewRequest,
  decisions: Decisions,
  result: ReviewResult,
): Promise<void> => {
  const interactive = !request.options.yes && isInteractive();
  const offered = new Set<string>();

  for (;;) {
    const mentioned = missingDeps(
      result.approved.map(({ skill, files }) => ({ ...skill, files })),
      request.skills,
      (name) => offered.has(name) || request.lock.skills[name] !== undefined,
    );
    for (const dep of mentioned) offered.add(dep.name);
    const missing = await reportRecordedElsewhere(mentioned, request.other, request.agents);
    if (missing.length === 0) return;

    // A shadowed copy shares its name with the listed skill, so only its own command adds it.
    const offerable = interactive ? missing.filter((dep) => !dep.shadowed) : [];
    const printed = missing.filter((dep) => !offerable.includes(dep));
    if (printed.length > 0) {
      reportNotInstalled(
        printed,
        { source: request.source.id, root: request.root, ...request.rev },
        request,
      );
    }
    if (offerable.length === 0) return;
    warnMentions(offerable, "Not installed");

    const picked = new Set(
      await decisions.pickDependencies(offerable.map((dep) => offerFor(request, dep))),
    );
    if (picked.size === 0) return;
    const batch = request.skills.filter((skill) =>
      offerable.some((dep) => picked.has(dep.name) && refersTo(dep, skill)),
    );
    await reviewBatch(request, batch, decisions, result);
  }
};

export const reviewNewSkills = async (
  request: ReviewRequest,
  decisions: Decisions = reviewDecisions("Install"),
): Promise<ReviewResult> => {
  logSourceCaution();
  const result: ReviewResult = { approved: [], declined: [], blocked: [] };
  const approved = await reviewBatch(request, request.selected, decisions, result);
  if (approved > 0) await expandDependencies(request, decisions, result);
  return result;
};
