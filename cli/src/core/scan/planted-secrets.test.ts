import { expect, test } from "bun:test";
import { renderFindings } from "../../ui/report.ts";
import type { RunReport } from "../run-report.ts";
import { renderUpdateReport } from "../update-report.ts";
import { factsOf, runScanners, type Finding } from "./index.ts";
import { newFindings } from "./new-findings.ts";
import { RULES, type Rule } from "./rule-list.ts";
import { plantedSkills, showsPlanted } from "./test-planted.ts";

const skills = await plantedSkills();

// The list of links shows whole addresses.
const notLinks = (findings: Finding[]): Finding[] =>
  findings.filter(({ rule }) => rule !== "external-url");

const reportOf = (name: string, findings: Finding[]): string => {
  const change = { from: { commit: "a" }, to: { commit: "b" }, stat: " x | 1 +" };
  const report: RunReport = {
    verb: "Updated",
    scope: "project",
    skills: [{ kind: "landed", name, label: "", findings, change }],
    lockfileChanged: true,
  };
  return renderUpdateReport(report);
};

test("secrets are planted in fixtures of every rule", () => {
  const planted = new Set(skills.map(({ rule }) => rule));
  const missing = (Object.keys(RULES) as Rule[]).filter((rule) => !planted.has(rule));
  expect(missing).toEqual([]);
});

test("no finding shows a planted secret, on the screen, in JSON, or in the report", () => {
  const shown = new Map<string, string>();
  for (const { rule, name, file } of skills) {
    const scanned = notLinks(runScanners({ name, files: [file] }));
    const fresh = notLinks(newFindings(undefined, { name, files: [file] }).findings);
    const outputs = {
      screen: String(renderFindings(name, scanned)),
      json: JSON.stringify(scanned.map(factsOf)),
      update: String(renderFindings(name, fresh)),
      report: reportOf(name, fresh),
      everything: JSON.stringify([scanned, fresh]),
    };
    for (const [output, text] of Object.entries(outputs)) {
      if (showsPlanted(text)) shown.set(`${rule}: ${output}`, text.slice(0, 600));
    }
  }
  expect([...shown]).toEqual([]);
});
