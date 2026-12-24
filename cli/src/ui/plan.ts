import type { Finding } from "../core/scan/index.ts";
import { plural } from "../core/plural.ts";
import {
  frameWidth,
  joinText,
  safe,
  skillName,
  wrapItems,
  type Printable,
  type SafeText,
} from "./style.ts";

interface Reviewed {
  name: string;
  findings: Finding[];
}

const worstSeverity = (findings: Finding[]): Finding["severity"] | undefined =>
  (["critical", "warn", "info"] as const).find((severity) =>
    findings.some((finding) => finding.severity === severity),
  );

export interface LeftOut {
  name: string;
  reason: "declined" | "blocked";
}

// What the write confirmation approves, printed directly above it.
export interface Plan {
  count: number;
  where: string;
  warn: string[];
  critical: string[];
  leftOut: LeftOut[];
  notDone: string;
  cooldown?: Printable | undefined;
  collisions?: Printable[];
}

const withSeverity = (reviewed: Reviewed[], severity: "warn" | "critical"): string[] =>
  reviewed.filter(({ findings }) => worstSeverity(findings) === severity).map(({ name }) => name);

// Skills split by their worst finding: the plan names each skill under one heading.
export const findingsOf = (reviewed: Reviewed[]): Pick<Plan, "warn" | "critical"> => ({
  warn: withSeverity(reviewed, "warn"),
  critical: withSeverity(reviewed, "critical"),
});

const named = (head: string, items: Printable[], columns: number): SafeText[] =>
  items.length === 0 ? [] : [wrapItems(`${items.length} ${head}:`, items, columns)];

export const renderPlan = (plan: Plan, columns = frameWidth()): SafeText =>
  joinText(
    [
      `${plural(plan.count, "skill")} ${plan.where}`,
      ...named("with warn findings", plan.warn.map(skillName), columns),
      ...named("with critical findings", plan.critical.map(skillName), columns),
      ...named(
        plan.notDone,
        plan.leftOut.map(({ name, reason }) => safe`${skillName(name)} (${reason})`),
        columns,
      ),
      ...(plan.cooldown === undefined ? [] : [plan.cooldown]),
    ],
    "\n",
  );

// "a", "a and b", "a, b, and c"
export const joinAnd = (items: string[]): string =>
  items.length <= 2
    ? items.join(" and ")
    : `${items.slice(0, -1).join(", ")}, and ${items.at(-1)!}`;
