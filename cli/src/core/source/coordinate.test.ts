import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { USAGE_ERROR } from "../usage.ts";
import { friendlySource, parseCoordinate, parseSource, repoName, retypeFor } from "./coordinate.ts";

test("owner/repo shorthand expands to a GitHub URL", () => {
  expect(parseCoordinate("owner/repo")).toEqual({
    repo: "https://github.com/owner/repo",
    kind: "git",
  });
});

test("segments past the repo are the skill, and @ref pins it", () => {
  expect(parseCoordinate("owner/repo/pdf")).toEqual({
    repo: "https://github.com/owner/repo",
    kind: "git",
    skill: "pdf",
  });
  expect(parseCoordinate("owner/repo/skills/tdd")).toMatchObject({ skill: "skills/tdd" });
  expect(parseCoordinate("owner/repo@v1.2.0")).toMatchObject({ ref: "v1.2.0" });
  expect(parseCoordinate("owner/repo/tdd@v1.2.0")).toMatchObject({
    repo: "https://github.com/owner/repo",
    skill: "tdd",
    ref: "v1.2.0",
  });
});

test("a ref after @ may hold slashes", () => {
  expect(parseCoordinate("owner/repo@feature/x")).toEqual({
    repo: "https://github.com/owner/repo",
    kind: "git",
    ref: "feature/x",
  });
  expect(parseCoordinate("owner/repo/tdd@release/1.0")).toMatchObject({
    skill: "tdd",
    ref: "release/1.0",
  });
  expect(parseCoordinate("https://example.com/o/r.git@feature/x")).toEqual({
    repo: "https://example.com/o/r.git",
    kind: "git",
    ref: "feature/x",
  });
  expect(parseCoordinate("git@github.com:o/r@feature/x")).toMatchObject({
    repo: "git@github.com:o/r",
    ref: "feature/x",
  });
  expect(parseCoordinate("git@example.com:/srv/repos/tools.git@feature/x")).toEqual({
    repo: "git@example.com:/srv/repos/tools.git",
    kind: "git",
    ref: "feature/x",
  });
  expect(parseCoordinate("ssh://git@example.com/acme/p.git@release/1.0")).toMatchObject({
    repo: "ssh://git@example.com/acme/p.git",
    ref: "release/1.0",
  });
  expect(parseCoordinate("file:///tmp/x.git@feature/x")).toMatchObject({
    repo: "file:///tmp/x.git",
    ref: "feature/x",
  });
});

test("an @ inside a URL path keeps its place in the path", () => {
  expect(parseCoordinate("https://github.com/o/r/tree/main/tool@beta/skills")).toEqual({
    repo: "https://github.com/o/r",
    kind: "git",
    tree: ["main", "tool@beta", "skills"],
  });
  expect(parseCoordinate("https://github.com/o/r/tree/main/tool.git@beta/skills")).toEqual({
    repo: "https://github.com/o/r",
    kind: "git",
    tree: ["main", "tool.git@beta", "skills"],
  });
  expect(parseCoordinate("https://github.com/o/r/tree/main/tool.git@v1")).toEqual({
    repo: "https://github.com/o/r",
    kind: "git",
    ref: "v1",
    tree: ["main", "tool.git"],
  });
  expect(parseCoordinate("file:///tmp/cache@2/repo.git")).toEqual({
    repo: "file:///tmp/cache@2/repo.git",
    kind: "git",
  });
  expect(parseCoordinate("file:///tmp/store/pkg@1.0/repo.git@v1")).toEqual({
    repo: "file:///tmp/store/pkg@1.0/repo.git",
    kind: "git",
    ref: "v1",
  });
  expect(parseCoordinate("file:///tmp/cache@2/repo.git@feature/x")).toEqual({
    repo: "file:///tmp/cache@2/repo.git",
    kind: "git",
    ref: "feature/x",
  });
});

test("an @ inside an SCP path stays in the path before .git@", () => {
  expect(parseCoordinate("git@example.com:/srv/cache@2/repo.git@v1")).toEqual({
    repo: "git@example.com:/srv/cache@2/repo.git",
    kind: "git",
    ref: "v1",
  });
  expect(parseCoordinate("git@example.com:/srv/cache@2/repo.git@feature/x")).toEqual({
    repo: "git@example.com:/srv/cache@2/repo.git",
    kind: "git",
    ref: "feature/x",
  });
});

test("an @ in a local directory name or at the start of a path segment is not a ref", () => {
  expect(parseCoordinate("./store/pkg@1.0.0/skill")).toEqual({
    repo: resolve("./store/pkg@1.0.0/skill"),
    kind: "local",
  });
  expect(parseCoordinate("https://example.com/@team/repo.git")).toEqual({
    repo: "https://example.com/@team/repo.git",
    kind: "git",
  });
});

test("# is refused as a usage error naming the path form", () => {
  for (const raw of ["owner/repo#pdf", "owner/repo@main#pdf", "o/r#", "./skill#a@v1"]) {
    expect(() => parseCoordinate(raw)).toThrow(
      "Put the skill in the path: owner/repo/tdd@v1.2.0 or ./repo/tdd.",
    );
  }
  try {
    parseCoordinate("owner/repo#pdf");
    expect.unreachable();
  } catch (e) {
    expect((e as Error).name).toBe(USAGE_ERROR);
  }
});

test("full URLs pass through with suffixes", () => {
  expect(parseCoordinate("https://github.com/o/r@develop")).toEqual({
    repo: "https://github.com/o/r",
    kind: "git",
    ref: "develop",
  });
  expect(parseCoordinate("git@github.com:o/r")).toMatchObject({
    repo: "git@github.com:o/r",
  });
  expect(parseCoordinate("git@github.com:o/r@v2")).toMatchObject({
    repo: "git@github.com:o/r",
    ref: "v2",
  });
});

test("local paths resolve to absolute local sources", () => {
  expect(parseCoordinate("./fixtures/repo")).toMatchObject({
    repo: resolve("./fixtures/repo"),
    kind: "local",
  });
  expect(parseCoordinate("/tmp/some/repo/skills/a")).toEqual({
    repo: "/tmp/some/repo/skills/a",
    kind: "local",
  });
  expect(parseCoordinate("file:///tmp/x@v1")).toMatchObject({
    repo: "file:///tmp/x",
    kind: "git",
    ref: "v1",
  });
});

test("~ expands to $HOME", () => {
  const prev = process.env.HOME;
  process.env.HOME = "/tmp/niksi-test-home";
  try {
    expect(parseCoordinate("~/dev/skill")).toMatchObject({
      repo: "/tmp/niksi-test-home/dev/skill",
      kind: "local",
    });
    expect(parseCoordinate("~")).toMatchObject({ repo: "/tmp/niksi-test-home", kind: "local" });
  } finally {
    process.env.HOME = prev;
  }
});

test("a single-segment relative path is not a GitHub shorthand", () => {
  expect(parseCoordinate("./skill")).toMatchObject({ repo: resolve("./skill"), kind: "local" });
  expect(parseCoordinate("../skill")).toMatchObject({ repo: resolve("../skill"), kind: "local" });
});

test("a local path cannot carry a ref", () => {
  expect(() => parseCoordinate("./skill@v1")).toThrow("Local paths cannot use @ref");
});

test("garbage is rejected", () => {
  expect(() => parseCoordinate("")).toThrow("empty");
  expect(() => parseCoordinate("justaname")).toThrow("Invalid coordinate");
  expect(() => parseCoordinate("o/r@")).toThrow("empty ref");
});

test("repoName strips .git and trailing slashes", () => {
  expect(repoName("https://github.com/o/superpowers")).toBe("superpowers");
  expect(repoName("https://github.com/o/r.git")).toBe("r");
  expect(repoName("/tmp/upstream/")).toBe("upstream");
  expect(repoName("git@host.example:repo.git")).toBe("repo");
  expect(repoName("deploy@host.example:team/repo.git")).toBe("repo");
  expect(repoName("git@[::1]:repo.git")).toBe("repo");
});

test("a GitHub tree URL yields the repo and an unsplit remainder", () => {
  expect(parseCoordinate("https://github.com/cursor/plugins/tree/main/pstack")).toEqual({
    repo: "https://github.com/cursor/plugins",
    kind: "git",
    tree: ["main", "pstack"],
  });
  expect(parseCoordinate("https://github.com/cursor/plugins/tree/main")).toEqual({
    repo: "https://github.com/cursor/plugins",
    kind: "git",
    tree: ["main"],
  });
});

test("a blob URL drops the filename, whichever way the ref splits", () => {
  expect(
    parseCoordinate("https://github.com/o/r/blob/main/pstack/skills/tdd/SKILL.md"),
  ).toMatchObject({ repo: "https://github.com/o/r", tree: ["main", "pstack", "skills", "tdd"] });
  expect(parseCoordinate("https://github.com/o/r/blob/main/SKILL.md")).toMatchObject({
    tree: ["main"],
  });
});

test("a URL naming a ref outright needs no split", () => {
  expect(parseCoordinate("https://github.com/o/r/releases/tag/v1.2.0")).toEqual({
    repo: "https://github.com/o/r",
    kind: "git",
    ref: "v1.2.0",
  });
  expect(parseCoordinate("https://github.com/o/r/commit/abc123")).toMatchObject({ ref: "abc123" });
});

test("query strings, www, and .git come off the repo URL", () => {
  expect(parseCoordinate("https://www.github.com/o/r.git/tree/main/x?tab=readme")).toEqual({
    repo: "https://github.com/o/r",
    kind: "git",
    tree: ["main", "x"],
  });
});

test("other forges parse by path shape, self-hosted included", () => {
  expect(parseCoordinate("https://gitlab.com/group/sub/repo/-/tree/main/x")).toEqual({
    repo: "https://gitlab.com/group/sub/repo",
    kind: "git",
    tree: ["main", "x"],
  });
  expect(parseCoordinate("https://codeberg.org/o/r/src/branch/main/x")).toMatchObject({
    repo: "https://codeberg.org/o/r",
    tree: ["main", "x"],
  });
  expect(parseCoordinate("https://bitbucket.org/o/r/src/main/x")).toMatchObject({
    tree: ["main", "x"],
  });
  expect(parseCoordinate("https://git.example.com/o/r/tree/main/x")).toMatchObject({
    repo: "https://git.example.com/o/r",
    tree: ["main", "x"],
  });
  expect(parseCoordinate("https://raw.githubusercontent.com/o/r/main/skills/tdd/SKILL.md")).toEqual(
    {
      repo: "https://github.com/o/r",
      kind: "git",
      tree: ["main", "skills", "tdd"],
    },
  );
});

test("a URL with no browser path is left alone as a clone URL", () => {
  expect(parseCoordinate("https://git.example.com/o/r.git")).toEqual({
    repo: "https://git.example.com/o/r.git",
    kind: "git",
  });
  expect(parseCoordinate("https://github.com/o/r")).toEqual({
    repo: "https://github.com/o/r",
    kind: "git",
  });
});

test("an explicit @ref wins over the ref the page showed", () => {
  expect(parseCoordinate("https://github.com/o/r/tree/main/x@v2")).toMatchObject({
    ref: "v2",
    tree: ["main", "x"],
  });
});

test("a URL carrying credentials is refused without echoing them", () => {
  for (const url of [
    "https://alice:ghp_secret@github.com/acme/private.git",
    "https://alice@github.com/acme/private.git",
    "https://alice:ghp_secret@github.com/acme/private/tree/main/skills",
    "https://alice:ghp_secret@github.com",
    "https://alice@github.com",
    "https://alice:ghp_secret@github.com@v1%zz",
    "http://github.com:ghp_secret@v1%zz",
    "https://alice:ghp_secret@github.com/acme/private.git@feature/x",
    "https://alice@github.com/acme/private@release/1.0",
  ]) {
    expect(() => parseCoordinate(url)).toThrow(
      "Remove the credentials from the URL.\nUse SSH or a git credential helper.",
    );
  }
});

test("a web URL keeps a non-default port", () => {
  expect(parseCoordinate("https://git.example.com:8443/o/r/tree/main/skills")).toMatchObject({
    repo: "https://git.example.com:8443/o/r",
    tree: ["main", "skills"],
  });
});

test("malformed percent-encoding in a web URL is a clear error", () => {
  expect(() => parseCoordinate("https://github.com/o/r/tree/main/%E0%A4%A")).toThrow(
    'Invalid percent-encoding in URL path segment "%E0%A4%A".',
  );
});

test("an ssh URL keeps its username and refuses a password", () => {
  expect(() => parseCoordinate("ssh://alice:pw@example.com/acme/p.git")).toThrow(
    "Remove the password from the URL.\nUse an SSH key.",
  );
  expect(parseCoordinate("ssh://git@example.com/acme/p.git")).toMatchObject({
    repo: "ssh://git@example.com/acme/p.git",
    kind: "git",
  });
});

test("plain HTTP is refused with the https form", () => {
  expect(() => parseCoordinate("http://github.com/acme/repo")).toThrow(
    "Plain HTTP is not supported.\nUse https://github.com/acme/repo.",
  );
  expect(() => parseCoordinate("http://github.com/acme/repo/tree/main/skills")).toThrow(
    "Plain HTTP is not supported.",
  );
});

test("parseSource keeps a source alone and names the caller's remedy otherwise", () => {
  expect(parseSource("o/r", "remedy").repo).toBe("https://github.com/o/r");
  expect(() => parseSource("o/r@v1.0.0", "Pass the skill name.")).toThrow(
    "o/r@v1.0.0 names a skill or ref inside a source.\nPass the skill name.",
  );
});

test("an SCP address takes any SSH user and a repo with no owner", () => {
  expect(parseCoordinate("git@host.example:repo.git")).toEqual({
    repo: "git@host.example:repo.git",
    kind: "git",
  });
  expect(parseCoordinate("git@host.example:repo.git@v1")).toEqual({
    repo: "git@host.example:repo.git",
    kind: "git",
    ref: "v1",
  });
  expect(parseCoordinate("deploy@host.example:team/repo.git")).toEqual({
    repo: "deploy@host.example:team/repo.git",
    kind: "git",
  });
  expect(parseCoordinate("deploy.bot-1@host.example:team/repo.git@v2")).toEqual({
    repo: "deploy.bot-1@host.example:team/repo.git",
    kind: "git",
    ref: "v2",
  });
  expect(parseCoordinate("deploy+ci@hö.st:o/r")).toEqual({
    repo: "deploy+ci@hö.st:o/r",
    kind: "git",
  });
});

test("a raw GitHub URL with a full ref drops refs/heads/ or refs/tags/ and records which", () => {
  expect(
    parseCoordinate("https://raw.githubusercontent.com/o/r/refs/heads/main/skills/tdd/SKILL.md"),
  ).toEqual({
    repo: "https://github.com/o/r",
    kind: "git",
    tree: ["main", "skills", "tdd"],
    refNamespace: "heads",
  });
  expect(
    parseCoordinate("https://raw.githubusercontent.com/o/r/refs/tags/v1.2.0/tdd/SKILL.md"),
  ).toEqual({
    repo: "https://github.com/o/r",
    kind: "git",
    tree: ["v1.2.0", "tdd"],
    refNamespace: "tags",
  });
  expect(parseCoordinate("https://github.com/o/r/tree/refs/heads/feature/skills")).toEqual({
    repo: "https://github.com/o/r",
    kind: "git",
    tree: ["refs", "heads", "feature", "skills"],
  });
});

test.each([
  ["https://github.com/owner/repo", "owner/repo"],
  ["git@github.com:owner/repo.git", "owner/repo"],
  ["https://gitlab.com/group/repo.git", "gitlab.com/group/repo"],
  ["file:///tmp/repo", "/tmp/repo"],
  ["/work/tools.git", "/work/tools.git"],
  ["local:./tools.git", "local:./tools.git"],
])("friendlySource(%p) is %p", (source, friendly) => {
  expect(friendlySource(source)).toBe(friendly);
});

test.each([
  ["tdd", "tdd looks like a skill name. Name its repository too:", "owner/repo", ["tdd"]],
  [
    "https://skills.sh/mattpocock/skills/tdd",
    "That is a skills.sh page. Name the repository and the skill:",
    "mattpocock/skills",
    ["tdd"],
  ],
  [
    "www.skills.sh/mattpocock/skills/tdd/?q=1",
    "That is a skills.sh page. Name the repository and the skill:",
    "mattpocock/skills",
    ["tdd"],
  ],
  [
    "https://skills.sh/mattpocock/skills",
    "That is a skills.sh page. Name the repository:",
    "mattpocock/skills",
    [],
  ],
])("retypeFor(%p) names the source and the skill to type", (raw, message, repository, skills) => {
  expect(retypeFor(raw)).toMatchObject({ message, retyped: { repository, skills } });
});

test("retypeFor leaves every other text to parseCoordinate", () => {
  for (const raw of [
    "",
    "owner/repo",
    "owner/repo/tdd",
    "./tdd",
    "~",
    ".",
    "tdd@v1",
    "github.com",
    "https://skills.sh",
    "https://skills.sh/trending",
    "https://notskills.sh/o/r/tdd",
    "https://example.com/skills.sh/o/r",
    "git@github.com:o/r",
  ]) {
    expect(retypeFor(raw)).toBeUndefined();
  }
});

test("a secret in a source that does not parse is refused without repeating it", () => {
  for (const raw of [
    "user:FAKE@example.com/o/r",
    "user:FAKE@example.com/o/r@v1",
    "user:FAKE@",
    "https://user:FAKE@",
    "https://user:FAKE@@v1",
    "ssh://git:FAKE@host:org/repo",
    "ssh://git:FAKE@host/org/repo",
    "ssh://git:FAKE@",
    "ssh://git:FAKE@@v1",
    "SSH://git:FAKE@host:org/repo",
    "git+ssh://git:FAKE@host/o/r",
    "ftp://user:FAKE@host/o/r",
  ]) {
    expect(() => parseCoordinate(raw)).toThrow(
      /^Remove the (?:credentials|password) from the URL\.\n/u,
    );
  }
  for (const raw of [
    "https://user:FA/KE@host/o/r",
    "ssh://git:FA/KE@host:org/repo",
    "ssh://git:FA/KE@",
  ]) {
    expect(() => parseCoordinate(raw)).toThrow(/^(?!.*KE)[Ii]nvalid (?:URL|coordinate)/su);
  }
  expect(() => parseCoordinate("ssh://git@host:org/repo")).toThrow("Invalid URL. Use owner/repo");
  expect(parseCoordinate("git@example.com:o/r@v1")).toMatchObject({ ref: "v1" });
  expect(parseCoordinate("ssh://git@host:22/o/r@v1")).toMatchObject({ ref: "v1" });
  expect(parseCoordinate("ssh://git@[::1]:22/o/r")).toMatchObject({ kind: "git" });
});
