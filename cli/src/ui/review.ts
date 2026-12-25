import type { Lockfile } from "../core/install/lockfile.ts";
import type { Finding } from "../core/scan/index.ts";
import type { AgentId } from "../core/install/agents.ts";
import type { Scope } from "../core/paths.ts";
import type { Dependency, ListedSkill, Listing } from "../core/source/listing.ts";
import { reviewDecisions, type Decisions, type DependencyOffer } from "./decisions.ts";
import {
  reportNotAdded,
  reportRecordedElsewhere,
  noteMentions,
  type OtherScopeLock,
} from "./deps.ts";
import { fetchSkillFiles, type BrokenSkill, type SkillFiles } from "./flow.ts";
import { reviewSkills, type ReviewOptions } from "./gate.ts";
import { isInteractive } from "./prompt.ts";
import { requireDistinct } from "./refusal.ts";
import { logSkillError } from "./report.ts";
import { oneLine } from "./style.ts";

export interface ReviewRequest {
  listing: Listing;
  // The ref that the coordinate names.
  ref?: string | undefined;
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
  broken: BrokenSkill[];
}

const reviewBatch = async (
  request: ReviewRequest,
  batch: ListedSkill[],
  decisions: Decisions,
  result: ReviewResult,
): Promise<number> => {
  const { fetched, broken } = await fetchSkillFiles(request.listing, batch);
  for (const { skill, error } of broken) logSkillError(skill.name, error);
  result.broken.push(...broken);
  const reviews = await reviewSkills(
    fetched.map(({ skill, files }) => ({
      name: skill.name,
      files,
      warnings: skill.warnings ?? [],
      skill,
    })),
    request.options,
    decisions,
  );
  for (const review of reviews) {
    const { findings } = review;
    const { skill, files } = review.item;
    if (review.outcome === "approved") {
      result.approved.push({ skill, files, acceptedRules: review.acceptedRules, findings });
    } else result[review.outcome].push({ skill, findings });
  }
  return reviews.filter(({ outcome }) => outcome === "approved").length;
};

// A copy that the listing does not offer changes the discovery root, so only its own command adds it.
const isOffered = (listing: Listing, { skills }: Dependency): boolean =>
  skills.every((skill) => listing.offered.includes(skill));

const offersFor = ({ name, skills, from }: Dependency): DependencyOffer[] =>
  skills.map(({ selector, path, description }) => ({
    selector,
    label: name,
    ...(skills.length === 1 ? {} : { detail: path }),
    hint: oneLine(description) ?? `mentioned by ${from}`,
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
      reportNotAdded(printed, listing, request.ref, request);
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
  const result: ReviewResult = { approved: [], declined: [], blocked: [], broken: [] };
  const approved = await reviewBatch(request, request.selected, decisions, result);
  if (approved > 0) await expandDependencies(request, decisions, result);
  return result;
};
