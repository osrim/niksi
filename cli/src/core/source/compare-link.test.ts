import { expect, test } from "bun:test";
import { githubToken } from "../scan/test-secrets.ts";
import { compareLink } from "./compare-link.ts";

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);

test.each([
  ["https://github.com/acme/skills", "GitHub", "https://github.com/acme/skills/compare"],
  ["https://GitHub.com/acme/skills.git/", "GitHub", "https://github.com/acme/skills/compare"],
  ["https://www.github.com/acme/my.skills", "GitHub", "https://github.com/acme/my.skills/compare"],
  ["git@github.com:acme/skills.git", "GitHub", "https://github.com/acme/skills/compare"],
  ["ssh://git@github.com/acme/skills", "GitHub", "https://github.com/acme/skills/compare"],
  [
    "https://gitlab.com/group/sub/skills",
    "GitLab",
    "https://gitlab.com/group/sub/skills/-/compare",
  ],
  ["ssh://git@gitlab.com:22/a/b.git", "GitLab", "https://gitlab.com/a/b/-/compare"],
  ["https://gitlab.com:443/a/b", "GitLab", "https://gitlab.com/a/b/-/compare"],
  ["ssh://git@github.com:22/acme/skills", "GitHub", "https://github.com/acme/skills/compare"],
  ["https://github.com:443/acme/skills", "GitHub", "https://github.com/acme/skills/compare"],
  ["git@gitlab.com:22/a/b.git", "GitLab", "https://gitlab.com/22/a/b/-/compare"],
  ["git@gitlab.com:group/skills.git", "GitLab", "https://gitlab.com/group/skills/-/compare"],
])("%s has a compare page", (source, forge, page) => {
  expect(compareLink(source, OLD, NEW)).toEqual({ forge, url: `${page}/${OLD}...${NEW}` });
});

test.each([
  "https://git.acme.dev/acme/skills",
  "https://github.com.evil.dev/acme/skills",
  "https://evil.dev/github.com/acme/skills",
  "https://github.com:8443/acme/skills",
  "https://gitlab.com:8443/acme/skills",
  "ssh://git@gitlab.com:2222/acme/skills",
  "ssh://git@github.com:443/acme/skills",
  "https://github.com/acme/skills?token=a",
  "https://user@github.com/acme/skills",
  "https://github.com/acme/skills)[x](https://evil.dev",
  "https://github.com/acme",
  "git@constructor:acme/skills",
  "file:///github.com/acme/skills",
  "local:./skills",
])("%s has none", (source) => {
  expect(compareLink(source, OLD, NEW)).toBeUndefined();
});

test("a side without a commit has none", () => {
  expect(compareLink("https://github.com/acme/skills", undefined, NEW)).toBeUndefined();
  expect(compareLink("https://github.com/acme/skills", OLD, undefined)).toBeUndefined();
});

test("a repository path that holds a secret has none", () => {
  const token = githubToken("compare");
  for (const source of [
    `https://github.com/acme/${token}`,
    `git@gitlab.com:${token}/skills.git`,
    `https://gitlab.com/a/${token}.x/b`,
  ]) {
    expect(compareLink(source, OLD, NEW)).toBeUndefined();
  }
});
