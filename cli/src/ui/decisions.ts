import * as p from "@clack/prompts";
import type { Finding } from "../core/scan/index.ts";
import { pageSkills, type PagedSkill } from "./pager.ts";
import { unwrap } from "./prompt.ts";
import { escapeLine, skillName } from "./style.ts";

export interface DependencyOffer {
  name: string;
  hint: string;
}

type Stop = "critical" | "warn";

export interface Decisions {
  approve: (skill: PagedSkill, stop: Stop, findings: Finding[]) => Promise<boolean>;
  pickDependencies: (offers: DependencyOffer[]) => Promise<string[]>;
}

type Answer = "yes" | "no" | "read";

const READ_FILES = { value: "read", label: "Read files…", hint: "press q to return" } as const;

// Pulumi's details option: `Read files…` opens the pager and asks the same question again.
const select = async <T extends string>(
  message: string,
  options: p.Option<T | "read">[],
  initialValue: T,
  reading: PagedSkill[],
): Promise<T> => {
  for (;;) {
    const answer = unwrap(
      await p.select<T | "read">({ message, initialValue, options: [...options, READ_FILES] }),
    );
    if (answer !== "read") return answer;
    await pageSkills(reading);
  }
};

export const ask = async (
  message: string,
  initialValue: boolean,
  reading: PagedSkill[],
): Promise<boolean> => {
  if (reading.length === 0) return unwrap(await p.confirm({ message, initialValue }));
  const answer = await select<Exclude<Answer, "read">>(
    message,
    [
      { value: "yes", label: "Yes" },
      { value: "no", label: "No" },
    ],
    initialValue ? "yes" : "no",
    reading,
  );
  return answer === "yes";
};

const tally = (findings: Finding[]): [Stop, number][] =>
  (["critical", "warn"] as const).flatMap((severity): [Stop, number][] => {
    const count = findings.filter((finding) => finding.severity === severity).length;
    return count === 0 ? [] : [[severity, count]];
  });

const listed = (findings: Finding[]): string =>
  tally(findings)
    .map(([severity, count]) => `${count} ${severity}`)
    .join(" and ");

// "1 critical and 2 warn findings": the noun agrees with the last count.
const counted = (findings: Finding[]): string =>
  `${listed(findings)} ${tally(findings).at(-1)?.[1] === 1 ? "finding" : "findings"}`;

const pickDependencies = async (offers: DependencyOffer[]): Promise<string[]> =>
  unwrap(
    await p.multiselect<string>({
      message: "Add these dependencies?",
      options: offers.map(({ name, hint }) => ({ value: name, label: escapeLine(name), hint })),
      required: false,
    }),
  );

export type ReviewVerb = "Install" | "Record";

const approveCritical = async (
  verb: ReviewVerb,
  skill: PagedSkill,
  findings: Finding[],
): Promise<boolean> => {
  const name = skillName(skill.name);
  const answer = await select(
    `${name} has ${counted(findings)}. ${verb} it?`,
    [
      { value: "skip", label: `Skip ${name}` },
      { value: "anyway", label: `${verb} anyway` },
    ],
    "skip",
    [skill],
  );
  return answer === "anyway";
};

// The review questions of `add` (Install) and `adopt` (Record).
export const reviewDecisions = (verb: ReviewVerb): Decisions => ({
  approve: (skill, stop, findings) =>
    stop === "critical"
      ? approveCritical(verb, skill, findings)
      : ask(`${verb} ${skillName(skill.name)} with ${counted(findings)}?`, true, [skill]),
  pickDependencies,
});

// `update` keeps these questions until it gets its own block layout.
export const updateDecisions: Decisions = {
  approve: (skill, stop, findings) =>
    stop === "critical"
      ? ask(`Approve ${skillName(skill.name)} with ${listed(findings)} finding(s)?`, false, [skill])
      : ask(`Continue with ${skillName(skill.name)} and ${listed(findings)} finding(s)?`, true, [
          skill,
        ]),
  pickDependencies,
};
