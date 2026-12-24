import type { Lockfile } from "../core/install/lockfile.ts";
import { criticalRules, type Finding } from "../core/scan/index.ts";
import type { AgentId } from "../core/install/agents.ts";
import type { Scope } from "../core/paths.ts";
import type { Dependency, ListedSkill, Listing } from "../core/source/listing.ts";
import { reviewDecisions, type Decisions, type DependencyOffer } from "./decisions.ts";
import {
  reportNotInstalled,
  reportRecordedElsewhere,
  noteMentions,
  type OtherScopeLock,
} from "./deps.ts";
import { fetchSkillFiles, type SkillFiles } from "./flow.ts";
import { reviewSkills, type ReviewOptions } from "./gate.ts";
import { isInteractive } from "./prompt.ts";
import { requireDistinct } from "./refusal.ts";
import { escapeLine, summarize } from "./style.ts";

export interface ReviewRequest {
  listing: Listing;
  selected: ListedSkill[];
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
  skill: ListedSkill;
  findings: Finding[];
}

export interface ReviewResult {
  approved: ReviewedSkill[];
  declined: StoppedSkill[];
  blocked: StoppedSkill[];
}

const reviewBatch = async (
  request: ReviewRequest,
  batch: ListedSkill[],
  decisions: Decisions,
  result: ReviewResult,
): Promise<number> => {
  const fetched = await fetchSkillFiles(request.listing, batch);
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

// A copy that the listing does not offer changes the discovery root, so only its own command adds it.
const isOffered = (listing: Listing, { skills }: Dependency): boolean =>
  skills.every((skill) => listing.offered.includes(skill));

const offersFor = ({ name, skills, from }: Dependency): DependencyOffer[] =>
  skills.map(({ selector, description }) => ({
    selector,
    label: skills.length === 1 ? name : `${name}  ${selector}`,
    hint: summarize(description) ?? `mentioned by ${escapeLine(from)}`,
  }));

const expandDependencies = async (
  request: ReviewRequest,
  decisions: Decisions,
  result: ReviewResult,
): Promise<void> => {
  const { listing } = request;
  const interactive = !request.options.yes && isInteractive();
  const offered = new Set<string>();

  for (;;) {
    const mentioned = listing.missing(
      result.approved.map(({ skill, files }) => ({ ...skill, files })),
      (name) => offered.has(name) || request.lock.skills[name] !== undefined,
    );
    for (const dep of mentioned) offered.add(dep.name);
    const missing = await reportRecordedElsewhere(mentioned, request.other, request.agents);
    if (missing.length === 0) return;

    const offerable = interactive ? missing.filter((dep) => isOffered(listing, dep)) : [];
    const printed = missing.filter((dep) => !offerable.includes(dep));
    if (printed.length > 0) {
      reportNotInstalled(
        printed,
        listing,
        { source: listing.source.id, root: listing.root, ...listing.rev },
        request,
      );
    }
    if (offerable.length === 0) return;
    noteMentions(offerable, "Not installed");

    const picked = new Set(await decisions.pickDependencies(offerable.flatMap(offersFor)));
    if (picked.size === 0) return;
    const batch = listing.offered.filter(({ selector }) => picked.has(selector));
    requireDistinct(batch, listing.source.id);
    await reviewBatch(request, batch, decisions, result);
  }
};

export const reviewNewSkills = async (
  request: ReviewRequest,
  decisions: Decisions = reviewDecisions("Install"),
): Promise<ReviewResult> => {
  const result: ReviewResult = { approved: [], declined: [], blocked: [] };
  const approved = await reviewBatch(request, request.selected, decisions, result);
  if (approved > 0) await expandDependencies(request, decisions, result);
  return result;
};
