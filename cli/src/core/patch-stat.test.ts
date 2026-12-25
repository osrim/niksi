import { expect, test } from "bun:test";
import { statOf } from "./patch-stat.ts";
import type { FilePatch, PatchLine } from "./patch.ts";

const patch = (
  path: string,
  added: number,
  removed: number,
  over: Partial<FilePatch> = {},
): FilePatch => {
  const lines = [
    ...Array.from({ length: removed }, (): PatchLine => ({ sign: "-", text: "" })),
    ...Array.from({ length: added }, (): PatchLine => ({ sign: "+", text: "" })),
    { sign: " ", text: "" } as const,
  ];
  const hunks = [{ range: "", lines }];
  return { path, from: undefined, notes: [], header: [], hunks, bytes: undefined, ...over };
};

test("each file has a row with its changed lines, and the last row has the totals", () => {
  expect(
    statOf([
      patch("SKILL.md", 1, 1),
      patch("new.md", 12, 0, { from: "old.md" }),
      patch("run.sh", 0, 0),
      patch("logo.png", 0, 0, { hunks: [], bytes: [0, 30] }),
    ]),
  ).toBe(
    [
      " SKILL.md         |  2 +-",
      " old.md => new.md | 12 ++++++++++++",
      " run.sh           |  0",
      " logo.png         | Bin 0 -> 30 bytes",
      " 4 files changed, 13 insertions(+), 1 deletion(-)",
    ].join("\n"),
  );
});

test("a large change and a long name fit 74 columns, and a small part of a change stays visible", () => {
  const rows = statOf([patch(`docs/${"a".repeat(80)}.md`, 9000, 1), patch("b\nc", 1, 0)]).split(
    "\n",
  );

  expect(rows).toHaveLength(3);
  expect(rows[0]).toMatch(/^ …a{46}\.md \| 9001 \++-$/u);
  expect(rows[0]!.length).toBeLessThanOrEqual(74);
  expect(rows[1]).toMatch(/^ "b\\nc" +\| +1 \+$/u);
});

test("no files have no stat", () => {
  expect(statOf([])).toBe("");
});
