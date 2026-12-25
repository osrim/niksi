import { expect, test } from "bun:test";
import { npxFolder } from "./npx-folder.ts";

// Expected folders come from `sanitizeName` of vercel-labs/skills v1.12.2 and its tests.
test("npxFolder names the folder that npx skills installs a skill in", () => {
  for (const [name, folder] of [
    ["my-skill", "my-skill"],
    ["Foo-Bar", "foo-bar"],
    ["Base Skill", "base-skill"],
    ["__proto__", "__proto__"],
    ["../../etc/passwd", "etc-passwd"],
    ["..a.b..", "a.b"],
    [" .-.a.-.b.-. ", "a.-.b"],
    ["caf\u00E9", "caf"],
    ["\u4EE3\u7801 \u0301\u5BA1\u67E5", "\u4EE3\u7801-\u5BA1\u67E5"],
    ["\u0301", "unnamed-skill"],
    ["...", "unnamed-skill"],
    ["", "unnamed-skill"],
    ["a".repeat(300), "a".repeat(255)],
    ["\u4EE3".repeat(100), "\u4EE3".repeat(85)],
  ] as const) {
    expect(npxFolder(name)).toBe(folder);
  }
});
