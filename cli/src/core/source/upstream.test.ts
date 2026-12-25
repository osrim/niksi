import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { $ } from "bun";
import type { InstalledSkill } from "../install/destination.ts";
import {
  computeVerdicts,
  requestedNames,
  selectUpdates,
  type MovedVerdict,
  type OutdatedVerdict,
} from "./upstream.ts";
import { integrityOf } from "../skill/integrity.ts";
import { cloneOrFetch } from "./git.ts";
import { storeEntryPath } from "../install/store.ts";
import { skillPath } from "../install/link.ts";
import { applySkill } from "../install/apply.ts";
import { emptyLock } from "../install/lockfile.ts";
import { sourceFor } from "./index.ts";
import { commitAll as commitAt } from "../../test-cli.ts";
import type { Cooldown } from "./release-age.ts";

const NO_COOLDOWN: Cooldown = { days: 0, now: 0 };

let tmp: string;
let upstream: string;
let skill: InstalledSkill;
let v1 = "";
let v2 = "";
let prevHome: string | undefined;

const commitAll = async (message: string): Promise<string> => {
  await $`git -C ${upstream} add -A`.quiet();
  await $`git -C ${upstream} -c commit.gpgsign=false -c user.email=test@test -c user.name=test commit -q -m ${message}`.quiet();
  return (await $`git -C ${upstream} rev-parse HEAD`.text()).trim();
};

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "niksi-upstream-test-"));
  prevHome = process.env.HOME;
  process.env.HOME = tmp;
  process.env.XDG_CACHE_HOME = join(tmp, "cache");
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  process.env.CLAUDE_HOME = join(tmp, "claude-home");

  upstream = join(tmp, "upstream");
  await mkdir(join(upstream, "skills", "demo"), { recursive: true });
  await $`git -C ${upstream} init -q -b main --template=`.quiet();
  await writeFile(join(upstream, "skills", "demo", "SKILL.md"), "v1\n");
  await writeFile(join(upstream, "skills", "demo", "extra.md"), "extra\n");
  await mkdir(join(upstream, "skills", "orphan"), { recursive: true });
  await writeFile(join(upstream, "skills", "orphan", "SKILL.md"), "orphan\n");
  await writeFile(join(upstream, "skills", "orphan", "helper.md"), "helper\n");
  await mkdir(join(upstream, "skills", "hollow"), { recursive: true });
  await writeFile(join(upstream, "skills", "hollow", "SKILL.md"), "hollow\n");
  v1 = await commitAll("v1");
  await $`git -C ${upstream} -c tag.gpgSign=false -c tag.forceSignAnnotated=false tag pinned-tag`.quiet();

  const files = await sourceFor(upstream).fetchFiles(v1, "skills/demo");
  skill = {
    name: "demo",
    source: upstream,
    branch: "main",
    path: "skills/demo",
    commit: v1,
    integrity: integrityOf(files),
    track: "auto",
  };

  await writeFile(join(upstream, "skills", "demo", "SKILL.md"), "v2\n");
  await rm(join(upstream, "skills", "demo", "extra.md"));
  await writeFile(join(upstream, "skills", "demo", "new.md"), "new\n");
  await rm(join(upstream, "skills", "orphan", "SKILL.md"));
  await rm(join(upstream, "skills", "hollow", "SKILL.md"));
  await mkdir(join(upstream, "skills", "hollow", "SKILL.md"));
  await writeFile(join(upstream, "skills", "hollow", "SKILL.md", "inner.md"), "inner\n");
  v2 = await commitAll("v2");
  await cloneOrFetch(upstream);
});

afterAll(async () => {
  process.env.HOME = prevHome;
  await rm(tmp, { recursive: true, force: true });
});

test("computeVerdicts detects upstream changes", async () => {
  const [verdict] = await computeVerdicts([skill], [], NO_COOLDOWN);
  expect(verdict!.kind).toBe("outdated");
  expect(verdict!.upstream.commit).toBe(v2);
  expect(verdict!.ahead).toBe(1);
});

test("the diff describes the update", async () => {
  const [verdict] = await computeVerdicts([skill], [], NO_COOLDOWN);
  const changes = await verdict!.source.changes(
    await verdict!.source.fetchFiles(v1, skill.path),
    await verdict!.source.fetchFiles(v2, skill.path),
    storeEntryPath(skill.source, skill.name, skill.integrity),
  );
  expect(changes.patch).toContain("-v1");
  expect(changes.patch).toContain("+v2");
});

test("update through the pipeline = new store entry + new canonical copy; the old entry survives", async () => {
  const [verdict] = await computeVerdicts([skill], [], NO_COOLDOWN);
  const source = verdict!.source;
  const lock = emptyLock();

  await applySkill(
    {
      name: skill.name,
      source: skill.source,
      path: skill.path,
      revision: { commit: v1, branch: "main", track: "auto" },
      files: () => source.fetchFiles(v1, skill.path),
    },
    { kind: "link", scope: "global", agents: ["claude"], lock },
  );
  const oldEntry = storeEntryPath(skill.source, skill.name, skill.integrity);
  expect(lock.skills[skill.name]!.commit).toBe(v1);
  expect(lock.skills[skill.name]!.integrity).toBe(skill.integrity);

  const newFiles = await source.fetchFiles(v2, skill.path);
  await applySkill(
    {
      name: skill.name,
      source: skill.source,
      path: skill.path,
      revision: verdict!.upstream,
      files: () => Promise.resolve(newFiles),
    },
    { kind: "link", scope: "global", agents: ["claude"], lock },
  );

  const target = skillPath(skill.name, "global", "claude");
  const newEntry = storeEntryPath(skill.source, skill.name, integrityOf(newFiles));
  expect(await readFile(join(newEntry, "SKILL.md"), "utf8")).toBe("v2\n");
  expect(await readFile(join(target, "SKILL.md"), "utf8")).toBe("v2\n");
  expect(await readFile(join(target, "new.md"), "utf8")).toBe("new\n");
  expect(lock.skills[skill.name]!.commit).toBe(v2);
  expect(lock.skills[skill.name]!.integrity).toBe(integrityOf(newFiles));
  expect(await readFile(join(oldEntry, "SKILL.md"), "utf8")).toBe("v1\n");
  expect(await readFile(join(oldEntry, "extra.md"), "utf8")).toBe("extra\n");
});

test("verdict is clean once the commit matches head", async () => {
  const [verdict] = await computeVerdicts([{ ...skill, commit: v2 }], [], NO_COOLDOWN);
  expect(verdict!.kind).toBe("up-to-date");
});

test("gone: upstream removed the skill's path", async () => {
  const [verdict] = await computeVerdicts([{ ...skill, path: "skills/removed" }], [], NO_COOLDOWN);
  expect(verdict!.kind).toBe("gone");
});

test("gone: upstream deleted SKILL.md but kept supporting files", async () => {
  const [verdict] = await computeVerdicts(
    [{ ...skill, name: "orphan", path: "skills/orphan" }],
    [],
    NO_COOLDOWN,
  );
  expect(verdict!.kind).toBe("gone");
});

test("gone: upstream replaced SKILL.md with a directory", async () => {
  const [verdict] = await computeVerdicts(
    [{ ...skill, name: "hollow", path: "skills/hollow" }],
    [],
    NO_COOLDOWN,
  );
  expect(verdict!.kind).toBe("gone");
});

test("an unreachable upstream does not take down the batch", async () => {
  const dead: InstalledSkill = { ...skill, name: "dead", source: join(tmp, "gone") };
  const [good, bad] = await computeVerdicts([{ ...skill, commit: v2 }, dead], [], NO_COOLDOWN);
  expect(good!.kind).toBe("up-to-date");
  expect(bad).toMatchObject({
    kind: "unreachable",
    error: expect.stringContaining("cannot reach"),
  });
});

test("a git entry missing its commit or branch is an error, not a crash", async () => {
  const { commit: _c, ...noCommit } = skill;
  const { branch: _b, ...noBranch } = skill;
  const [a, b] = await computeVerdicts([noCommit, noBranch], [], NO_COOLDOWN);
  expect(a).toMatchObject({ kind: "unreachable", error: expect.stringContaining("no commit") });
  expect(b).toMatchObject({ kind: "unreachable", error: expect.stringContaining("no branch") });
});

test("track auto tracks the latest semver tag, not branch HEAD", async () => {
  await $`git -C ${upstream} -c tag.gpgSign=false -c tag.forceSignAnnotated=false tag v0.1.0 ${v1}`.quiet();
  await cloneOrFetch(upstream);
  let [verdict] = await computeVerdicts([skill], [], NO_COOLDOWN);
  expect(verdict!.upstream.commit).toBe(v1);
  expect(verdict!.upstream.tag).toBe("v0.1.0");
  expect(verdict!.kind).toBe("up-to-date");

  await $`git -C ${upstream} -c tag.gpgSign=false -c tag.forceSignAnnotated=false tag v0.2.0 ${v2}`.quiet();
  await cloneOrFetch(upstream);
  [verdict] = await computeVerdicts([skill], [], NO_COOLDOWN);
  expect(verdict!.upstream.commit).toBe(v2);
  expect(verdict!.upstream.tag).toBe("v0.2.0");
  expect(verdict!.kind).toBe("outdated");
});

test("a pinned skill needs a name", async () => {
  const pinned = { ...skill, track: "pin" as const, pinnedAs: "pinned-tag" };
  const [held] = await computeVerdicts([pinned], [], NO_COOLDOWN);
  const [named] = await computeVerdicts([pinned], [skill.name], NO_COOLDOWN);
  expect(held!.kind).toBe("pinned");
  expect(named!.kind).toBe("outdated");
});

test("a rewritten pinned tag never auto-updates", async () => {
  await $`git -C ${upstream} -c tag.gpgSign=false -c tag.forceSignAnnotated=false tag -f pinned-tag ${v2}`.quiet();
  await cloneOrFetch(upstream);
  const pinned = { ...skill, track: "pin" as const, pinnedAs: "pinned-tag" };
  const [verdict] = await computeVerdicts([pinned], [skill.name], NO_COOLDOWN);
  expect(verdict).toMatchObject({
    kind: "rewritten",
    pinnedAs: "pinned-tag",
    expected: v1,
    actual: v2,
  });
});

test("moved without outdated is a bump", async () => {
  await writeFile(join(upstream, "README.md"), "release-only\n");
  const v3 = await commitAll("release-only");
  await $`git -C ${upstream} -c tag.gpgSign=false -c tag.forceSignAnnotated=false tag v0.3.0 ${v3}`.quiet();
  await cloneOrFetch(upstream);
  const [verdict] = await computeVerdicts([{ ...skill, commit: v2 }], [], NO_COOLDOWN);
  expect(verdict!.kind).toBe("moved");
});

test("a rewritten pinned ref wins over a removed skill", async () => {
  await rm(join(upstream, "skills", "demo"), { recursive: true });
  const v4 = await commitAll("removed");
  await $`git -C ${upstream} -c tag.gpgSign=false -c tag.forceSignAnnotated=false tag v0.4.0 ${v4}`.quiet();
  await $`git -C ${upstream} -c tag.gpgSign=false -c tag.forceSignAnnotated=false tag -f pinned-tag ${v4}`.quiet();
  await cloneOrFetch(upstream);
  const pinned = { ...skill, track: "pin" as const, pinnedAs: "pinned-tag" };
  const [verdict] = await computeVerdicts([pinned], [], NO_COOLDOWN);
  expect(verdict).toMatchObject({ kind: "rewritten", expected: v1, actual: v4 });
});

const outdatedStatus = (name: string): OutdatedVerdict => ({
  kind: "outdated",
  skill: {
    name,
    source: "r",
    branch: "main",
    path: `skills/${name}`,
    commit: "a".repeat(40),
    integrity: "sha256-qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqo=",
    track: "auto",
  },
  source: sourceFor("r"),
  upstream: { commit: "b".repeat(40), branch: "main", track: "auto" as const },
  ahead: 1,
});

const outdatedSet = [outdatedStatus("alpha"), outdatedStatus("beta")];

test("selectUpdates: explicit names select matching outdated skills", () => {
  const s = selectUpdates(outdatedSet, ["alpha"], false);
  expect(s.selected.map((x) => x.skill.name)).toEqual(["alpha"]);
  expect(s.skipped).toEqual([]);
  expect(s.needsPrompt).toBe(false);
});

test("selectUpdates: names not in the outdated set are reported as skipped", () => {
  const s = selectUpdates(outdatedSet, ["alpha", "gamma"], false);
  expect(s.selected.map((x) => x.skill.name)).toEqual(["alpha"]);
  expect(s.skipped).toEqual(["gamma"]);
});

test("selectUpdates: names win over --all", () => {
  const s = selectUpdates(outdatedSet, ["beta"], true);
  expect(s.selected.map((x) => x.skill.name)).toEqual(["beta"]);
});

test("selectUpdates: --all takes everything without prompting", () => {
  const s = selectUpdates(outdatedSet, [], true);
  expect(s.selected).toHaveLength(2);
  expect(s.needsPrompt).toBe(false);
});

test("selectUpdates: no names, no --all: prompt needed", () => {
  const s = selectUpdates(outdatedSet, [], false);
  expect(s.selected).toEqual([]);
  expect(s.needsPrompt).toBe(true);
});

test("requestedNames: names win, --all takes every unpinned skill, neither asks", () => {
  const pinned = { ...outdatedStatus("pinned").skill, track: "pin" as const };
  const skills = [outdatedStatus("alpha").skill, pinned];
  expect(requestedNames(skills, ["pinned"], true)).toEqual(["pinned"]);
  expect(requestedNames(skills, [], true)).toEqual(["alpha"]);
  expect(requestedNames(skills, [], false)).toBeUndefined();
});

describe("cooldown", () => {
  const DAY = 86_400;
  const TAGGED = 1_700_000_000;
  let dated: InstalledSkill;

  beforeAll(async () => {
    const repo = join(tmp, "dated");
    await mkdir(join(repo, "skills", "demo"), { recursive: true });
    await $`git -C ${repo} init -q -b main --template=`.quiet();
    await writeFile(join(repo, "skills", "demo", "SKILL.md"), "v1\n");
    const first = await commitAt(repo, "v1", TAGGED - 30 * DAY);
    const files = await sourceFor(repo).fetchFiles(first, "skills/demo");
    await writeFile(join(repo, "skills", "demo", "SKILL.md"), "v2\n");
    await commitAt(repo, "v2", TAGGED);
    await $`git -C ${repo} -c tag.gpgSign=false tag v2.0.0`.quiet();
    await writeFile(join(repo, "skills", "demo", "SKILL.md"), "v3\n");
    await commitAt(repo, "unreleased", TAGGED + 10 * DAY);
    await cloneOrFetch(repo);
    dated = {
      name: "demo",
      source: repo,
      branch: "main",
      path: "skills/demo",
      commit: first,
      integrity: integrityOf(files),
      track: "auto",
    };
  });

  test("an upstream tag younger than the cooldown waits, aged by its own commit", async () => {
    const [verdict] = await computeVerdicts([dated], [], { days: 3, now: TAGGED + DAY });
    expect(verdict).toMatchObject({ kind: "outdated", age: DAY, waiting: true });
    expect(verdict!.upstream.tag).toBe("v2.0.0");
  });

  test("an upstream tag as old as the cooldown does not wait", async () => {
    const [verdict] = await computeVerdicts([dated], [], { days: 3, now: TAGGED + 3 * DAY });
    expect(verdict).toMatchObject({ kind: "outdated", age: 3 * DAY, waiting: false });
  });

  test("a named skill does not wait", async () => {
    const [verdict] = await computeVerdicts([dated], ["demo"], { days: 3, now: TAGGED + DAY });
    expect(verdict).toMatchObject({ kind: "outdated", waiting: false });
  });

  test("0 days turns the cooldown off", async () => {
    const [verdict] = await computeVerdicts([dated], [], { days: 0, now: TAGGED + DAY });
    expect(verdict).toMatchObject({ kind: "outdated", waiting: false });
  });

  test("a moved skill does not wait, however young its commit", async () => {
    const repo = join(tmp, "dated-moved");
    await mkdir(join(repo, "skills", "demo"), { recursive: true });
    await $`git -C ${repo} init -q -b main --template=`.quiet();
    await writeFile(join(repo, "skills", "demo", "SKILL.md"), "v1\n");
    const first = await commitAt(repo, "v1", TAGGED - 30 * DAY);
    await $`git -C ${repo} -c tag.gpgSign=false tag v1.0.0`.quiet();
    const files = await sourceFor(repo).fetchFiles(first, "skills/demo");
    await writeFile(join(repo, "README.md"), "release notes\n");
    await commitAt(repo, "release only", TAGGED);
    await $`git -C ${repo} -c tag.gpgSign=false tag v1.1.0`.quiet();
    await cloneOrFetch(repo);
    const installed = { ...dated, source: repo, commit: first, integrity: integrityOf(files) };
    const [verdict] = await computeVerdicts([installed], [], { days: 3, now: TAGGED + DAY });
    expect(verdict).toMatchObject({ kind: "moved", age: DAY });
    expect(verdict).not.toHaveProperty("waiting");
    expect(selectUpdates([verdict as MovedVerdict], [], true).selected).toHaveLength(1);
  });

  test("a pinned skill reports pinned, not waiting", async () => {
    const pinned = { ...dated, track: "pin" as const, pinnedAs: "v1" };
    const [verdict] = await computeVerdicts([pinned], [], { days: 3, now: TAGGED + DAY });
    expect(verdict!.kind).toBe("pinned");
  });

  test("a local source has no age and never waits", async () => {
    const dir = join(tmp, "local-cooldown");
    await mkdir(join(dir, "demo"), { recursive: true });
    await writeFile(join(dir, "demo", "SKILL.md"), "local v2\n");
    const local: InstalledSkill = {
      name: "demo",
      source: `local:${dir}`,
      path: "demo",
      integrity: dated.integrity,
      track: "auto",
    };
    const [verdict] = await computeVerdicts([local], [], { days: 3, now: TAGGED });
    expect(verdict).toMatchObject({ kind: "outdated", waiting: false });
    expect(verdict!.age).toBeUndefined();
  });
});

test("selectUpdates: --all leaves out a waiting candidate, a name takes it", () => {
  const waiting = { ...outdatedStatus("beta"), waiting: true };
  const set = [outdatedStatus("alpha"), waiting];
  expect(selectUpdates(set, [], true).selected.map((x) => x.skill.name)).toEqual(["alpha"]);
  expect(selectUpdates(set, ["beta"], false).selected.map((x) => x.skill.name)).toEqual(["beta"]);
});
