import { expect, spyOn, test } from "bun:test";
import type { DiscoveredSkill } from "../core/source/discover.ts";
import { GitSource } from "../core/source/git-source.ts";
import { listingWith } from "../test-cli.ts";
import { captureOutput } from "../test-output.ts";
import { requireDistinct, selectTyped } from "./refusal.ts";

const SOURCE = new GitSource("https://github.com/o/r");

const at = (path: string): DiscoveredSkill => ({ name: path.split("/").at(-1)!, path });

const refusalOf = (run: () => unknown): string => {
  const exit = spyOn(process, "exit").mockImplementation(() => {
    throw new Error("exit");
  });
  const output = captureOutput();
  try {
    expect(run).toThrow("exit");
    expect(exit).toHaveBeenCalledWith(1);
    return output.text();
  } finally {
    exit.mockRestore();
    output.restore();
  }
};

test("each refusal says what to type instead, and escapes the text that comes from the source", async () => {
  const listing = await listingWith(
    [
      at("skills/demo"),
      at("plugins/t\tx/skills/demo"),
      at("plugins/a/skills/twin"),
      at("plugins/t\tx/skills/twin"),
    ],
    "",
    SOURCE,
  );
  for (const [typed, message] of [
    [
      ["plugins/t\tx/skills/demo", "twin"],
      "plugins/t^Ix/skills/demo must be added on its own, as the only skill in `nik add`.",
    ],
    [
      ["twin"],
      "twin has more than one match. Pass a path:\n  plugins/a/skills/twin\n  'plugins/t^Ix/skills/twin'",
    ],
    [
      ["skills/nope"],
      "o/r has no skill called skills/nope.\nSkills: demo, plugins/a/skills/twin, ",
    ],
    [["no\tpe", "nada"], "o/r has no skills called no^Ipe, nada."],
    [["dem"], "o/r has no skill called dem.\nDid you mean demo?"],
    [
      ["plugins/a/skills/twin", "plugins/t\tx/skills/twin"],
      "Cannot install two skills named twin: plugins/a/skills/twin and plugins/t^Ix/skills/twin.\nPick one.",
    ],
  ] as const) {
    expect(refusalOf(() => selectTyped(listing, [...typed]))).toContain(message);
  }
});

test("skills with distinct names and a known selection pass", async () => {
  const listing = await listingWith([at("skills/demo"), at("skills/tdd")], "", SOURCE);
  expect(selectTyped(listing, ["tdd"]).skills.map((skill) => skill.path)).toEqual(["skills/tdd"]);
  requireDistinct(listing.offered, SOURCE.id);
});
