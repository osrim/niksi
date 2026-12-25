import type { Finding } from "../core/scan/index.ts";
import { pageSkills, READ_CHANGES, type PagedSkill, type SessionContent } from "./pager.ts";
import { askConfirm, askMultiselect, askSelect } from "./prompt.ts";
import type { Choice } from "./search-picker.ts";
import { safe, skillName, type Printable, type SafeText } from "./style.ts";

export interface DependencyOffer {
  selector: string;
  label: string;
  detail?: string;
  hint: string;
}

type Stop = "critical" | "warn";

export interface Decisions {
  approve: (skill: PagedSkill, stop: Stop, findings: Finding[]) => Promise<boolean>;
  pickDependencies: (offers: DependencyOffer[]) => Promise<string[]>;
}

const SCAN_HINT = "the scan only matches known patterns. Press q to return";

const readChoices = (reading: PagedSkill[]): Choice<SessionContent>[] =>
  reading.some(({ diff }) => diff?.patch)
    ? [
        { value: "changes", label: READ_CHANGES, hint: "press q to return" },
        { value: "files", label: "Read all files…", hint: SCAN_HINT },
      ]
    : [{ value: "files", label: "Read files…", hint: SCAN_HINT }];

const isReading = (answer: string): answer is SessionContent =>
  answer === "changes" || answer === "files";

// Pulumi's details option: reading opens the pager and asks the same question again.
const select = async <T extends string>(
  message: Printable,
  options: Choice<T>[],
  initialValue: T,
  reading: PagedSkill[],
): Promise<T> => {
  for (;;) {
    const answer = await askSelect<T | SessionContent>({
      message,
      initialValue,
      options: [...options, ...readChoices(reading)],
    });
    if (!isReading(answer)) return answer;
    await pageSkills(reading, answer);
  }
};

export const ask = async (
  message: Printable,
  initialValue: boolean,
  reading: PagedSkill[],
): Promise<boolean> => {
  if (reading.length === 0) return askConfirm({ message, initialValue });
  const answer = await select<"yes" | "no">(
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

// "1 critical and 2 warn findings": the noun agrees with the total. `update` counts only new ones.
const counted = (findings: Finding[], verb: ReviewVerb): string => {
  const shown = (["critical", "warn"] as const)
    .map((severity) => [severity, findings.filter((f) => f.severity === severity).length] as const)
    .filter(([, count]) => count > 0);
  const total = shown.reduce((sum, [, count]) => sum + count, 0);
  const age = verb === "Update" ? "new " : "";
  const named = shown.map(([severity, count]) => `${count} ${age}${severity}`).join(" and ");
  return `${named} ${total === 1 ? "finding" : "findings"}`;
};

const pickDependencies = (offers: DependencyOffer[]): Promise<string[]> =>
  askMultiselect({
    message: "Add these dependencies?",
    options: offers.map(({ selector, ...shown }) => ({ value: selector, ...shown })),
    noun: "skill",
    required: false,
  });

export type ReviewVerb = "Install" | "Record" | "Update";

const skipLabel = (verb: ReviewVerb, name: SafeText): Printable =>
  verb === "Update" ? "Keep the installed version" : safe`Skip ${name}`;

const approveCritical = async (
  verb: ReviewVerb,
  skill: PagedSkill,
  findings: Finding[],
): Promise<boolean> => {
  const name = skillName(skill.name);
  const answer = await select(
    safe`${name} has ${counted(findings, verb)}. ${verb} it?`,
    [
      { value: "skip", label: skipLabel(verb, name) },
      { value: "anyway", label: `${verb} anyway` },
    ],
    "skip",
    [skill],
  );
  return answer === "anyway";
};

// The review questions of `add` (Install), `adopt` (Record), and `update` (Update).
export const reviewDecisions = (verb: ReviewVerb): Decisions => ({
  approve: (skill, stop, findings) =>
    stop === "critical"
      ? approveCritical(verb, skill, findings)
      : ask(safe`${verb} ${skillName(skill.name)} with ${counted(findings, verb)}?`, true, [skill]),
  pickDependencies,
});
