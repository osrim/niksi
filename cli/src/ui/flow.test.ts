import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { chmod, mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import type { AgentId } from "../core/install/agents.ts";
import { applySkill } from "../core/install/apply.ts";
import { linkSkill, writeCanonical } from "../core/install/link.ts";
import { loadLock, readLock, type LoadedLockfile } from "../core/install/lockfile.ts";
import type { SkillFile } from "../core/skill/files.ts";
import { integrityOf } from "../core/skill/integrity.ts";
import { ensureClone, git } from "../core/source/git.ts";
import { openRevision } from "../core/source/listing.ts";
import { GitSource } from "../core/source/git-source.ts";
import type { InstalledSkill } from "../core/install/destination.ts";
import type { Scope } from "../core/paths.ts";
import { IntegrityError, materialize } from "../core/install/store.ts";
import { fetchSkillFiles, land, landAndClose, reportRestoreError, restoreSkill } from "./flow.ts";
import { captureEnv } from "../test-env.ts";
import { captureOutput } from "../test-output.ts";

let tmp: string;
let cwd: string;

const restoreEnv = captureEnv("NIKSI_HOME", "XDG_CACHE_HOME");

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "niksi-flow-test-"));
  cwd = process.cwd();
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  process.env.XDG_CACHE_HOME = join(tmp, "cache");
});

afterAll(async () => {
  process.chdir(cwd);
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

test("lands later items after a failure, writes the lock, and hides links", async () => {
  const root = join(tmp, "project");
  await mkdir(root, { recursive: true });
  expect((await git(["init", "--quiet"], root)).code).toBe(0);
  process.chdir(root);

  const files = [{ path: "SKILL.md", content: Buffer.from("demo\n"), mode: "100644" }];
  await writeCanonical("works", files, "project");
  await linkSkill("works", "project", "claude");

  const loaded = await loadLock("project");
  const landed = await land({
    items: ["fails", "works"],
    name: (item) => item,
    apply: (item) => {
      if (item === "fails") return Promise.reject(new Error("nope"));
      loaded.lock.skills[item] = {
        source: "local:demo",
        path: "",
        integrity: "sha256-qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqo=",
        track: "auto",
      };
      return Promise.resolve({ success: "worked" });
    },
    scope: "project",
    lock: loaded,
  });

  expect(landed).toEqual({ applied: 1, failed: 1, lockfileChanged: true });
  expect((await readLock("project")).skills).toEqual(loaded.lock.skills);
  expect(await readFile(join(root, ".git", "info", "exclude"), "utf8")).toContain(
    ".claude/skills/works",
  );
});

test.each([
  ["fails", 1, "0 landed, 1 failed"],
  ["works", 0, "1 landed, 0 failed"],
])("a command without a report whose item %s exits %i", async (item, code, line) => {
  process.exitCode = 0;
  const output = captureOutput();
  try {
    await landAndClose({
      items: [item],
      name: (name) => name,
      apply: (name) => (name === "fails" ? Promise.reject(new Error("nope")) : Promise.resolve({})),
      scope: "global",
      lock: null,
      outro: ({ applied, failed }) => `${applied} landed, ${failed} failed`,
    });

    expect(process.exitCode).toBe(code);
    expect(output.text()).toContain(line);
  } finally {
    output.restore();
    process.exitCode = 0;
  }
});

test("a rewrite of a version 1 lockfile counts as a change even when every write fails", async () => {
  const root = join(tmp, "v1-project");
  await mkdir(root, { recursive: true });
  expect((await git(["init", "--quiet"], root)).code).toBe(0);
  process.chdir(root);
  const v1 = {
    lockfileVersion: 1,
    skills: {
      kept: {
        source: "local:demo",
        path: "",
        integrity: "sha256-qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqo=",
        track: "auto",
      },
    },
  };
  await writeFile(join(root, "niksi-lock.json"), `${JSON.stringify(v1, null, 2)}\n`);
  const output = captureOutput();
  try {
    const landed = await land({
      items: ["fails"],
      name: (item) => item,
      apply: () => Promise.reject(new Error("nope")),
      scope: "project",
      lock: await loadLock("project"),
    });

    expect(landed.lockfileChanged).toBe(true);
    expect(await readFile(join(root, "niksi-lock.json"), "utf8")).toContain('"lockfileVersion": 2');
  } finally {
    output.restore();
  }
});

test("fetches a batch of many skills from one partial clone", async () => {
  const work = join(tmp, "batch-work");
  const remote = join(tmp, "batch-remote.git");
  const names = Array.from({ length: 19 }, (_, i) => `skill-${String(i).padStart(2, "0")}`);
  for (const name of names) {
    const dir = join(work, "skills", name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), `---\nname: ${name}\n---\n`);
    for (let n = 0; n < 8; n++) await writeFile(join(dir, `ref-${n}.md`), `${name} ${n}\n`);
  }
  const big = Buffer.alloc(300_000, 7);
  await writeFile(join(work, "skills", names[0]!, "big.bin"), big);
  await $`git -C ${work} init -q -b main`.quiet();
  await $`git -C ${work} add -A`.quiet();
  await $`git -C ${work} -c commit.gpgsign=false -c user.email=t@t -c user.name=t commit -q -m batch`.quiet();
  await $`git init -q --bare -b main ${remote}`.quiet();
  await $`git -C ${remote} config uploadpack.allowFilter true`.quiet();
  await $`git -C ${work} push -q ${remote} main`.quiet();

  const source = new GitSource(`file://${remote}`);
  const clone = await ensureClone(source.id);
  expect((await git(["config", "remote.origin.promisor"], clone)).out).toBe("true");

  const rev = await source.resolve();
  const commit = rev.commit!;
  const bigOid = (await git(["ls-tree", commit, "skills/skill-00/big.bin"], clone)).out.split(
    /\s+/u,
  )[2]!;
  const missing = (await git(["rev-list", "--objects", "--missing=print", commit], clone)).out;
  expect(missing).toContain(`?${bigOid}`);

  const listing = await openRevision(source, rev);
  expect(listing.offered.map((skill) => skill.name)).toEqual(names);

  const { fetched, broken } = await fetchSkillFiles(listing, listing.offered);
  expect(broken).toEqual([]);
  expect(fetched.map(({ files }) => files.length)).toEqual([
    10, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
  ]);
  expect(fetched[0]!.skill.name).toBe("skill-00");
  expect(fetched[0]!.files.find((file) => file.path === "big.bin")!.content).toEqual(big);
  expect(fetched[18]!.skill.name).toBe("skill-18");
  expect(fetched[18]!.files.find((file) => file.path === "ref-7.md")!.content.toString()).toBe(
    "skill-18 7\n",
  );
});

const version = (text: string): SkillFile[] => [
  { path: "SKILL.md", content: Buffer.from(text), mode: "100644" },
];

const landCopies = async (
  items: { name: string; text: string; agents: AgentId[]; managed: AgentId[] }[],
  loaded: LoadedLockfile,
): Promise<{ printed: string; failed: number }> => {
  const output = captureOutput();
  let failed: number;
  try {
    ({ failed } = await land({
      items,
      name: (item) => item.name,
      apply: async ({ name, text, agents, managed }) => ({
        ...(await applySkill(
          {
            name,
            source: "local:/demo",
            path: name,
            revision: { track: "auto" },
            files: () => Promise.resolve(version(text)),
          },
          {
            kind: "agent-copy",
            scope: "project",
            agents,
            managed,
            lock: loaded.lock,
          },
        )),
        success: "copied",
      }),
      scope: "project",
      lock: loaded,
    }));
  } finally {
    output.restore();
  }
  return { printed: output.text(), failed };
};

// Restores write access first so a failed assertion cannot block the temporary directory cleanup.
const unlockLeftover = async (parent: string, name: string): Promise<string | undefined> => {
  const leftover = (await readdir(parent)).find((entry) => entry.startsWith(`.${name}.`));
  if (leftover === undefined) return undefined;
  await chmod(join(parent, leftover, "old", "locked"), 0o755);
  return join(parent, leftover);
};

describe.skipIf(process.getuid?.() === 0)("land after filesystem changes", () => {
  let root: string;

  beforeAll(async () => {
    root = join(tmp, "copies");
    await mkdir(root, { recursive: true });
    expect((await git(["init", "--quiet"], root)).code).toBe(0);
    process.chdir(root);
  });

  test("a failure after an earlier placement changed keeps the old entry and lands later items", async () => {
    const loaded = await loadLock("project");
    const both: AgentId[] = ["claude", "universal"];
    await landCopies([{ name: "broken", text: "v1\n", agents: both, managed: [] }], loaded);
    const before = (await readLock("project")).skills["broken"];
    const universal = join(root, ".agents", "skills");
    await chmod(universal, 0o555);

    const { printed, failed } = await landCopies(
      [
        { name: "broken", text: "v2\n", agents: both, managed: both },
        { name: "fine", text: "v1\n", agents: ["claude"], managed: [] },
      ],
      loaded,
    ).finally(() => chmod(universal, 0o755));

    expect(failed).toBe(1);
    expect(printed).toContain("broken: ");
    const skills = (await readLock("project")).skills;
    expect(skills["broken"]).toEqual(before!);
    expect(skills["fine"]!.integrity).toBe(integrityOf(version("v1\n")));
    expect(await readFile(join(root, ".claude", "skills", "broken", "SKILL.md"), "utf8")).toBe(
      "v2\n",
    );
    expect(await readFile(join(universal, "broken", "SKILL.md"), "utf8")).toBe("v1\n");
    expect(await readFile(join(root, ".claude", "skills", "fine", "SKILL.md"), "utf8")).toBe(
      "v1\n",
    );
  });

  test("a directory left before a later placement failed is still reported", async () => {
    const loaded = await loadLock("project");
    const both: AgentId[] = ["claude", "universal"];
    await landCopies([{ name: "doubled", text: "v1\n", agents: both, managed: [] }], loaded);
    const parent = join(root, ".claude", "skills");
    const locked = join(parent, "doubled", "locked");
    await mkdir(locked);
    await writeFile(join(locked, "notes.md"), "mine\n");
    await chmod(locked, 0o555);
    const universal = join(root, ".agents", "skills");
    await chmod(universal, 0o555);

    const { printed, failed } = await landCopies(
      [{ name: "doubled", text: "v2\n", agents: both, managed: both }],
      loaded,
    ).finally(() => chmod(universal, 0o755));

    const leftover = await unlockLeftover(parent, "doubled");

    expect(failed).toBe(1);
    expect(leftover).toBeDefined();
    expect(printed).toContain(leftover!);
  });

  test("a directory left after a replacement is reported and the entry is recorded", async () => {
    const loaded = await loadLock("project");
    const locked = join(root, ".claude", "skills", "fine", "locked");
    await mkdir(locked);
    await writeFile(join(locked, "notes.md"), "mine\n");
    await chmod(locked, 0o555);

    const { printed, failed } = await landCopies(
      [{ name: "fine", text: "v2\n", agents: ["claude"], managed: ["claude"] }],
      loaded,
    );
    const leftover = await unlockLeftover(join(root, ".claude", "skills"), "fine");

    expect(failed).toBe(0);
    expect((await readLock("project")).skills["fine"]!.integrity).toBe(
      integrityOf(version("v2\n")),
    );
    expect(leftover).toBeDefined();
    expect(printed).toContain(leftover!);
  });
});

const recorded = (name: string, source: string): InstalledSkill => ({
  name,
  source,
  path: name,
  integrity: integrityOf(version("v1\n")),
  track: "auto",
});

const reported = (entry: InstalledSkill, error: unknown, scope: Scope = "project"): string => {
  const output = captureOutput();
  try {
    reportRestoreError(entry, scope, error);
  } finally {
    output.restore();
  }
  return output.text();
};

describe("restoring a recorded skill", () => {
  let root: string;

  beforeAll(async () => {
    root = join(tmp, "restore");
    await mkdir(join(root, ".git"), { recursive: true });
    process.chdir(root);
  });

  const localEntry = async (name: string, stored: boolean): Promise<InstalledSkill> => {
    const dir = join(root, "skills", name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), "v1\n");
    const integrity = integrityOf(version("v1\n"));
    if (stored) await materialize("local:./skills", name, version("v1\n"), integrity);
    await writeFile(join(dir, "SKILL.md"), "v2\n");
    return { name, source: "local:./skills", path: name, integrity, track: "auto" };
  };

  test.each([true, false])(
    "a changed local source fails the same way whether the store holds the recorded content: %p",
    async (stored) => {
      const entry = await localEntry(`changed-${stored}`, stored);

      const error = await restoreSkill(entry, "project", ["claude"]).catch((e: unknown) => e);

      const printed = reported(entry, error);
      expect(printed).toContain(`${entry.name}: source changed since niksi-lock.json`);
      expect(printed).toContain(`nik update ${entry.name}`);
      expect(await readdir(join(root, ".niksi", "skills")).catch(() => [])).not.toContain(
        entry.name,
      );
    },
  );

  test.each([true, false])(
    "a gone local source fails the same way whether the store holds the recorded content: %p",
    async (stored) => {
      const entry = await localEntry(`gone-${stored}`, stored);
      await rm(join(root, "skills", entry.name), { recursive: true });

      const error = await restoreSkill(entry, "project", ["claude"]).catch((e: unknown) => e);

      const printed = reported(entry, error, "global");
      expect(printed).toContain(`${entry.name}: source no longer has ${entry.name}.`);
      expect(printed).toContain(
        `Run nik remove ${entry.name} -g to stop tracking it. Any installed files stay until you delete them.`,
      );
      expect(await readdir(join(root, ".niksi", "skills")).catch(() => [])).not.toContain(
        entry.name,
      );
    },
  );

  test("a failed restore of a disabled skill leaves what took its path meanwhile", async () => {
    const entry: InstalledSkill = {
      ...recorded("released", "https://example.com/o/r.git"),
      commit: "a".repeat(40),
      disabled: true,
    };
    const canonical = join(root, ".niksi", "skills", entry.name);
    const fetching = spyOn(GitSource.prototype, "fetchFiles").mockImplementation(async () => {
      await mkdir(canonical, { recursive: true });
      await writeFile(join(canonical, "SKILL.md"), "someone else's skill\n");
      throw new Error("network down");
    });
    try {
      const error = await restoreSkill(entry, "project", ["claude"]).catch((e: unknown) => e);
      expect((error as Error).message).toBe("network down");
    } finally {
      fetching.mockRestore();
    }

    expect(await readFile(join(canonical, "SKILL.md"), "utf8")).toBe("someone else's skill\n");
  });

  test("an integrity mismatch in a local skill suggests nik update in its scope", () => {
    const entry = recorded("local", "local:/skills");
    const mismatch = new IntegrityError("sha256-a", "sha256-b");

    expect(reported(entry, mismatch)).toContain("Run nik update local to review");
    expect(reported(entry, mismatch, "global")).toContain("Run nik update local -g to review");
    expect(reported(entry, mismatch)).not.toContain("nik add");
  });

  test("an integrity mismatch in a git skill suggests nik add", () => {
    const entry = recorded("remote", "https://example.com/o/r.git");

    const printed = reported(entry, new IntegrityError("sha256-a", "sha256-b"));

    expect(printed).toContain("source files do not match niksi-lock.json");
    expect(printed).toContain("nik add");
  });
});

test("restoreSkill replaces an edit only when the user agreed to lose it", async () => {
  const root = join(tmp, "unasked-restore");
  await mkdir(join(root, ".git"), { recursive: true });
  await mkdir(join(root, "source"));
  await writeFile(join(root, "source", "SKILL.md"), "demo\n");
  process.chdir(root);
  const entry: InstalledSkill = {
    name: "demo",
    source: "local:./source",
    path: "",
    integrity: integrityOf([{ path: "SKILL.md", content: Buffer.from("demo\n"), mode: "100644" }]),
    track: "auto",
    copy: true,
    copyPath: "vendor",
  };
  await restoreSkill(entry, "project", []);
  const installed = join(root, "vendor", "demo", "SKILL.md");
  await writeFile(installed, "mine\n");

  await expect(restoreSkill(entry, "project", [])).rejects.toThrow("so niksi kept it.");
  expect(await readFile(installed, "utf8")).toBe("mine\n");

  await restoreSkill(entry, "project", [], { discardEdits: true });
  expect(await readFile(installed, "utf8")).toBe("demo\n");
});
