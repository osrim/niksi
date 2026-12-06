import { expect, test } from "bun:test";
import { renderPlan, type Plan } from "./plan.ts";

const plan = (over: Partial<Plan> = {}): Plan => ({
  count: 8,
  where: "to .claude/skills and .agents/skills",
  warn: [],
  critical: [],
  leftOut: [],
  notDone: "not added",
  ...over,
});

const lines = (text: string): string[] => Bun.stripANSI(text).split("\n");

test("the plan names the destination, the skills with findings, and the skills left out", () => {
  expect(
    lines(
      renderPlan(
        plan({
          warn: ["delta", "golf"],
          leftOut: [{ name: "india", reason: "declined" }],
        }),
      ),
    ),
  ).toEqual([
    "8 skills to .claude/skills and .agents/skills",
    "2 with warn findings: delta, golf",
    "1 not added: india (declined)",
  ]);
});

test("a skill approved with a critical finding is named after the warn ones", () => {
  expect(
    lines(
      renderPlan(
        plan({
          count: 3,
          warn: ["delta"],
          critical: ["india"],
          leftOut: [
            { name: "juliet", reason: "declined" },
            { name: "kilo", reason: "blocked" },
          ],
          notDone: "not adopted",
        }),
      ),
    ),
  ).toEqual([
    "3 skills to .claude/skills and .agents/skills",
    "1 with warn findings: delta",
    "1 with critical findings: india",
    "2 not adopted: juliet (declined), kilo (blocked)",
  ]);
});

test("a clean batch is one line, whatever its size", () => {
  expect(lines(renderPlan(plan({ count: 1 })))).toEqual([
    "1 skill to .claude/skills and .agents/skills",
  ]);
  const findings: Partial<Plan> = {
    warn: ["delta", "golf"],
    leftOut: [{ name: "india", reason: "declined" }],
  };
  expect(lines(renderPlan(plan({ count: 9, ...findings })))).toHaveLength(3);
  expect(lines(renderPlan(plan({ count: 38, ...findings })))).toHaveLength(3);
});

test("long name lists wrap inside an 80-column frame", () => {
  const warn = Array.from({ length: 12 }, (_, index) => `warn-skill-${index}`);

  const rendered = lines(renderPlan(plan({ warn }), 77));

  expect(rendered.length).toBeGreaterThan(2);
  for (const line of rendered) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(77);
  expect(rendered.slice(1).join(" ")).toContain("warn-skill-11");
});

test("names are escaped", () => {
  expect(lines(renderPlan(plan({ warn: ["evil\u001B[2J"] })))[1]).toBe(
    "1 with warn findings: evil^[[2J",
  );
});

test("the cooldown line is the last line of the plan", () => {
  expect(
    lines(
      renderPlan(
        plan({
          count: 2,
          warn: ["delta"],
          leftOut: [{ name: "india", reason: "declined" }],
          cooldown: "v2.0.0 is 1 day old, inside the 3-day cooldown.",
        }),
      ),
    ),
  ).toEqual([
    "2 skills to .claude/skills and .agents/skills",
    "1 with warn findings: delta",
    "1 not added: india (declined)",
    "v2.0.0 is 1 day old, inside the 3-day cooldown.",
  ]);
});
