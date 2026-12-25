import { expect, test } from "bun:test";
import type { SkillFile } from "../skill/files.ts";
import { ghSkillHint, parseSkillsLock, skillsLockHint } from "./provenance.ts";

const skillMd = (text: string): SkillFile[] => [
  { path: "SKILL.md", content: Buffer.from(text), mode: "100644" },
];

// The shape `gh skill install` writes, from cli/cli internal/skills/frontmatter.
const GH_INSTALLED = `---
description: Fill PDF forms.
metadata:
    github-path: skills/pdf
    github-ref: v1.2.0
    github-repo: https://github.com/anthropics/skills
    github-tree-sha: 4b825dc642cb6eb9a060e54bf8d69288fbee4904
name: pdf
---
# PDF
`;

test("ghSkillHint reads the repository, path, and tree that gh skill records", () => {
  expect(ghSkillHint(skillMd(GH_INSTALLED))).toEqual({
    source: "https://github.com/anthropics/skills",
    path: "skills/pdf",
    tree: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
    via: "gh skill metadata",
  });
});

test("ghSkillHint pins to github-pinned", () => {
  const pinned = GH_INSTALLED.replace(
    "    github-ref:",
    "    github-pinned: v1.2.0\n    github-ref:",
  );
  expect(ghSkillHint(skillMd(pinned))?.pinned).toBe("v1.2.0");
});

test("ghSkillHint ignores a SKILL.md without gh metadata, or with an unusable one", () => {
  expect(ghSkillHint(skillMd("---\nname: pdf\n---\n"))).toBeUndefined();
  expect(ghSkillHint(skillMd("no frontmatter"))).toBeUndefined();
  expect(ghSkillHint(skillMd("---\n[broken\n---\n"))).toBeUndefined();
  expect(ghSkillHint([])).toBeUndefined();
  const local = "---\nname: pdf\nmetadata:\n  local-path: /work/pdf\n---\n";
  expect(ghSkillHint(skillMd(local))).toBeUndefined();
  const http = GH_INSTALLED.replace("https://github.com", "http://github.com");
  expect(ghSkillHint(skillMd(http))).toBeUndefined();
  const escape = GH_INSTALLED.replace("github-path: skills/pdf", "github-path: ../pdf");
  expect(ghSkillHint(skillMd(escape))).toBeUndefined();
});

test("ghSkillHint uses only an https repository, as gh skill writes", () => {
  for (const repo of [
    "ssh://git@example.com/anthropics/skills",
    "git@example.com:anthropics/skills",
    "file:///tmp/skills",
    "anthropics/skills",
  ]) {
    const other = GH_INSTALLED.replace("https://github.com/anthropics/skills", repo);
    expect(ghSkillHint(skillMd(other))).toBeUndefined();
  }
});

// The shape `npx skills` writes, from vercel-labs/skills src/lock/local.ts.
const PROJECT_LOCK = JSON.stringify({
  version: 1,
  skills: {
    pdf: {
      source: "anthropics/skills",
      sourceType: "github",
      skillPath: "skills/pdf/SKILL.md",
      computedHash: "ab12",
    },
    pinned: {
      source: "acme/tools",
      sourceUrl: "https://git.example.com/acme/tools.git",
      ref: "v2.0.0",
      sourceType: "git",
      skillPath: "SKILL.md",
      computedHash: "cd34",
    },
    mine: { source: "./my-skills/mine", sourceType: "local", computedHash: "ef56" },
    npm: { source: "some-package", sourceType: "node_modules", computedHash: "0000" },
  },
});

test("parseSkillsLock maps each remote entry to its source, path, and pinned ref", () => {
  const { hints, problem } = parseSkillsLock(PROJECT_LOCK, "skills-lock.json");
  expect(problem).toBeUndefined();
  expect(hints.get("pdf")).toEqual({
    source: "https://github.com/anthropics/skills",
    path: "skills/pdf",
    via: "skills-lock.json",
  });
  expect(hints.get("pinned")).toEqual({
    source: "https://git.example.com/acme/tools.git",
    path: "",
    pinned: "v2.0.0",
    via: "skills-lock.json",
  });
  expect(hints.has("mine")).toBe(false);
  expect(hints.has("npm")).toBe(false);
});

// The global lockfile that npx skills and gh skill share, version 3.
test("parseSkillsLock reads the global lockfile and its pinnedRef", () => {
  const global = JSON.stringify({
    version: 3,
    skills: {
      pdf: {
        source: "anthropics/skills",
        sourceType: "github",
        sourceUrl: "https://github.com/anthropics/skills.git",
        skillPath: "skills/pdf/SKILL.md",
        skillFolderHash: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
        installedAt: "2026-04-18T10:00:00Z",
        updatedAt: "2026-04-18T10:00:00Z",
        pinnedRef: "v1.2.0",
      },
    },
  });
  expect(parseSkillsLock(global, ".skill-lock.json").hints.get("pdf")).toEqual({
    source: "https://github.com/anthropics/skills",
    path: "skills/pdf",
    pinned: "v1.2.0",
    tree: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
    via: ".skill-lock.json",
  });
});

// The file `npx skills` 1.12.2 wrote for `add mattpocock/skills --skill grilling --skill tdd`, with
// the hash of tdd emptied, as a version 1 entry it could not verify has.
test("parseSkillsLock reads version 2, with or without a computedHash", () => {
  const entry = {
    commit: "688f28b1fffc493a91d0d92f4a41ec1a8a853194",
    source: "mattpocock/skills",
    sourceType: "github",
  };
  const project = JSON.stringify({
    skills: {
      grilling: {
        ...entry,
        computedHash: "d5a97de4772ce8bd340be2870235fe94a0c97ec19cfb33f1d9459d59a9dbbd40",
        skillPath: "skills/productivity/grilling/SKILL.md",
      },
      tdd: { ...entry, computedHash: "", skillPath: "skills/engineering/tdd/SKILL.md" },
    },
    version: 2,
  });
  const hint = { source: "https://github.com/mattpocock/skills", via: "skills-lock.json" };
  expect(parseSkillsLock(project, "skills-lock.json")).toEqual({
    hints: new Map([
      ["grilling", { ...hint, path: "skills/productivity/grilling" }],
      ["tdd", { ...hint, path: "skills/engineering/tdd" }],
    ]),
  });
});

test("parseSkillsLock names the file and what is wrong with it", () => {
  for (const [text, problem] of [
    ["", "not valid JSON"],
    ["<<<<<<< HEAD\n{}", "not valid JSON"],
    ["[]", "not a JSON object"],
    ["null", "not a JSON object"],
    ["{}", "missing version"],
    ['{"version":4,"packages":{}}', "unsupported lockfile version 4"],
    ['{"version":1}', "skills must be an object"],
    ['{"version":2,"skills":[]}', "skills must be an object"],
  ] as const) {
    expect(parseSkillsLock(text, "skills-lock.json")).toEqual({
      hints: new Map(),
      problem: `skills-lock.json: ${problem}`,
    });
  }
});

test("parseSkillsLock keeps the valid entries beside entries of the wrong shape", () => {
  const pdf = { source: "anthropics/skills", sourceType: "github" };
  const one = JSON.stringify({ version: 2, skills: { pdf, odd: { source: 7 } } });
  const parsed = parseSkillsLock(one, "skills-lock.json");
  expect([...parsed.hints.keys()]).toEqual(["pdf"]);
  expect(parsed.problem).toBe("skills-lock.json: invalid entry for odd");
  const two = JSON.stringify({ version: 2, skills: { odd: null, pdf, worse: "x" } });
  expect(parseSkillsLock(two, "skills-lock.json").problem).toBe(
    "skills-lock.json: invalid entries for odd, worse",
  );
});

test("parseSkillsLock reads a skill named __proto__ like any other", () => {
  const entry = '{"source":"acme/tools","sourceType":"github"}';
  const valid = parseSkillsLock(
    `{"version":2,"skills":{"__proto__":${entry},"beta":${entry}}}`,
    "skills-lock.json",
  );
  expect([...valid.hints.keys()]).toEqual(["__proto__", "beta"]);
  expect(valid.problem).toBeUndefined();

  const malformed = parseSkillsLock(
    `{"version":2,"skills":{"__proto__":null,"beta":${entry}}}`,
    "skills-lock.json",
  );
  expect([...malformed.hints.keys()]).toEqual(["beta"]);
  expect(malformed.problem).toBe("skills-lock.json: invalid entry for __proto__");
});

// The repository that the hint for `folder` names, when repo-N belongs to the Nth lockfile name.
const hintIn = (names: string[], folder: string, declared: string): string | undefined => {
  const skills = Object.fromEntries(
    names.map((name, index) => [name, { source: `acme/repo-${index}`, sourceType: "github" }]),
  );
  const { hints } = parseSkillsLock(JSON.stringify({ version: 2, skills }), "skills-lock.json");
  const files = skillMd(`---\nname: ${declared}\n---\n`);
  return skillsLockHint(hints, { name: folder, files })?.source.split("/").at(-1);
};

test("skillsLockHint finds the entry of the folder that npx skills made from its name", () => {
  expect(hintIn(["Base Skill"], "base-skill", "Base Skill")).toBe("repo-0");
  expect(hintIn(["Base Skill"], "base-skill", "edited")).toBe("repo-0");
  expect(hintIn(["Foo-Bar"], "Foo-Bar", "Foo-Bar")).toBe("repo-0");
  // Both names share the folder.
  expect(hintIn(["Foo Bar", "Foo-Bar"], "foo-bar", "Foo-Bar")).toBe("repo-1");
  expect(hintIn(["foo-bar", "Foo Bar"], "foo-bar", "Foo Bar")).toBe("repo-1");
  expect(hintIn(["Foo Bar", "foo-bar"], "foo-bar", "edited")).toBe("repo-1");
  expect(hintIn(["Foo Bar", "Foo-Bar"], "foo-bar", "edited")).toBeUndefined();
  expect(hintIn(["Foo Bar"], "other", "Foo Bar")).toBeUndefined();
});
