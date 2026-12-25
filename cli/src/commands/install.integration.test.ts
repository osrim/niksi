import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  cliRunner,
  commitAll,
  initRepo,
  makeSkill,
  terminalRunner,
  type RunCli,
  type RunTerminal,
} from "../test-cli.ts";
import { captureEnv } from "../test-env.ts";

let tmp: string;
let runCli: RunCli;
let runTerminal: RunTerminal;
const restoreEnv = captureEnv("HOME", "NIKSI_HOME");

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-install-cli-test-")));
  process.env.HOME = tmp;
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  runCli = cliRunner(tmp);
  runTerminal = terminalRunner(tmp);
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const project = async (name: string, ...skills: string[]): Promise<string> => {
  const root = join(tmp, name);
  await mkdir(join(root, ".git"), { recursive: true });
  for (const skill of skills) await makeSkill(join(root, "skills"), skill);
  return root;
};

const addLink = async (root: string, coordinate: string, ...names: string[]): Promise<void> => {
  const result = await runCli(root, "add", coordinate, ...names, "-p", "--agent", "claude", "-y");
  expect(result.exitCode).toBe(0);
  expect(result.stdout).not.toContain("\x1b");
};

const isLink = async (path: string): Promise<boolean> =>
  (await lstat(path).catch(() => null))?.isSymbolicLink() ?? false;

// A checkout carries the lockfile and the in-project sources, never the store or the links.
const checkout = async (from: string, name: string): Promise<{ root: string; run: RunCli }> => {
  const root = join(tmp, name);
  await mkdir(join(root, ".git"), { recursive: true });
  await cp(join(from, "niksi-lock.json"), join(root, "niksi-lock.json"));
  await cp(join(from, "skills"), join(root, "skills"), { recursive: true });
  return { root, run: cliRunner(join(tmp, `${name}-home`)) };
};

test("a fresh checkout installs every entry with --agent claude --yes", async () => {
  const origin = await project("ci-origin", "local");
  const repo = join(tmp, "ci-source");
  await makeSkill(repo, "remote");
  await initRepo(repo);
  await commitAll(repo, "first");
  await addLink(origin, "./skills/local");
  await addLink(origin, pathToFileURL(repo).href, "remote");
  const { root, run } = await checkout(origin, "ci-checkout");
  const lock = await readFile(join(root, "niksi-lock.json"), "utf8");

  const result = await run(root, "install", "--agent", "claude", "--yes");

  expect(result.exitCode).toBe(0);
  for (const name of ["local", "remote"]) {
    expect(await isLink(join(root, ".claude", "skills", name))).toBe(true);
    expect(await readFile(join(root, ".claude", "skills", name, "SKILL.md"), "utf8")).toContain(
      `name: ${name}`,
    );
  }
  expect(await readFile(join(root, "niksi-lock.json"), "utf8")).toBe(lock);
  expect(result.stdout).not.toContain("\x1b");
  expect(result.stdout).toContain("2 skills in place: 2 written, 0 already present");
  expect(result.stdout).not.toMatch(/(local|remote): /u);
  expect(result.stdout.trimEnd().split("\n").at(-1)).toContain("Installed 2 skills (project).");

  const again = await run(root, "install");

  expect(again.exitCode).toBe(0);
  expect(again.stdout).toContain("2 skills in place: 0 written, 2 already present");
  expect(again.stdout).not.toMatch(/(local|remote): /u);
});

test("add and install in several worktrees at once share an empty cache", async () => {
  const repo = join(tmp, "parallel-source");
  await makeSkill(repo, "remote");
  await initRepo(repo);
  await commitAll(repo, "first");
  const url = pathToFileURL(repo).href;
  const origin = await project("parallel-origin");
  await addLink(origin, url, "remote");
  const run = cliRunner(join(tmp, "parallel-home"));
  const adds = await Promise.all(["add-1", "add-2", "add-3"].map((name) => project(name)));
  const installs = await Promise.all(
    ["install-1", "install-2", "install-3"].map(async (name) => {
      const root = await project(name);
      await cp(join(origin, "niksi-lock.json"), join(root, "niksi-lock.json"));
      return root;
    }),
  );

  const results = await Promise.all([
    ...adds.map((root) => run(root, "add", url, "remote", "-p", "--agent", "claude", "-y")),
    ...installs.map((root) => run(root, "install")),
  ]);

  expect(results.map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0, 0]);
  for (const root of [...adds, ...installs]) {
    expect(existsSync(join(root, ".claude", "skills", "remote", "SKILL.md"))).toBe(true);
  }
});

test.each([
  ["changed", false],
  ["changed", true],
  ["gone", false],
  ["gone", true],
] as const)(
  "a %s local source skips that entry, installs the rest, and exits 1 (shared store: %p)",
  async (state, sharedStore) => {
    const origin = await project(`${state}-origin-${sharedStore}`, "changed", "intact");
    await addLink(origin, "./skills/changed");
    await addLink(origin, "./skills/intact");
    const checkedOut = await checkout(origin, `${state}-checkout-${sharedStore}`);
    const { root } = checkedOut;
    const run = sharedStore ? runCli : checkedOut.run;
    const stored = await readdir(join(tmp, "niksi-home", "store", "local_."));
    expect(stored.some((entry) => entry.startsWith("changed@"))).toBe(true);
    if (state === "changed") await makeSkill(join(root, "skills"), "changed", "tampered\n");
    else await rm(join(root, "skills", "changed"), { recursive: true });
    const lock = await readFile(join(root, "niksi-lock.json"), "utf8");

    const result = await run(root, "install", "--agent", "claude", "--yes");

    expect(result.exitCode).toBe(1);
    expect(await readFile(join(root, "niksi-lock.json"), "utf8")).toBe(lock);
    expect(await isLink(join(root, ".claude", "skills", "intact"))).toBe(true);
    expect(await isLink(join(root, ".claude", "skills", "changed"))).toBe(false);
    expect(await lstat(join(root, ".niksi", "skills", "changed")).catch(() => null)).toBeNull();
    expect(result.stdout).toContain("Failed (1)");
    expect(result.stdout).toContain(
      state === "changed"
        ? "changed: source changed since niksi-lock.json"
        : "changed: source no longer has",
    );
    expect(result.stdout.trimEnd().split("\n").at(-1)).toContain(
      "Installed 1 of 2 skills (project). 1 failed.",
    );
  },
);

const modifiedLink = async (name: string): Promise<{ root: string; file: string }> => {
  const root = await project(name, "demo");
  await addLink(root, "./skills/demo");
  const file = join(root, ".niksi", "skills", "demo", "SKILL.md");
  await writeFile(file, "local edit\n");
  return { root, file };
};

test("install keeps a modified link skill without a terminal", async () => {
  const { root, file } = await modifiedLink("modified-piped");

  const result = await runCli(root, "install", "--agent", "claude");

  expect(result.exitCode).toBe(1);
  expect(await readFile(file, "utf8")).toBe("local edit\n");
  expect(result.stdout).toContain("Kept your edits (1)");
  expect(result.stderr).not.toContain("demo:");
});

test("install asks before restoring a modified link skill in a terminal", async () => {
  const { root, file } = await modifiedLink("modified-terminal");

  const kept = await runTerminal(
    root,
    [{ on: "Restore 1 modified skill from the source?", send: "\r" }],
    "install",
    "--agent",
    "claude",
  );
  expect(kept.exitCode).toBe(1);
  expect(await readFile(file, "utf8")).toBe("local edit\n");
  expect(kept.stdout).toContain("Kept your edits (1)");
  expect(kept.stdout).toContain("demo: modified since install");
  expect(kept.stdout).not.toContain("skipped");
  expect(kept.stdout).not.toContain("nik install -y");
  expect(kept.stdout).toContain("Nothing installed. 1 kept your edits.");

  const restored = await runTerminal(
    root,
    [{ on: "Restore 1 modified skill from the source?", send: "y\r" }],
    "install",
    "--agent",
    "claude",
  );
  expect(restored.exitCode).toBe(0);
  expect(await readFile(file, "utf8")).toContain("name: demo");
  expect(restored.stdout).toContain("1 skill in place: 1 written, 0 already present");
});

test("install --yes restores a modified link skill", async () => {
  const { root, file } = await modifiedLink("modified-yes");

  const result = await runCli(root, "install", "--agent", "claude", "--yes");

  expect(result.exitCode).toBe(0);
  expect(await readFile(file, "utf8")).toContain("name: demo");
  expect(await isLink(join(root, ".claude", "skills", "demo"))).toBe(true);
});

test("a teammate's install restores recorded link agents and picks agents only for the rest", async () => {
  const origin = await project("agents-origin", "recorded", "legacy");
  const added = await runCli(
    origin,
    "add",
    "./skills/recorded",
    "-p",
    "--agent",
    "claude,universal",
    "-y",
  );
  expect(added.exitCode).toBe(0);
  await addLink(origin, "./skills/legacy");
  const lockfile = join(origin, "niksi-lock.json");
  const written = JSON.parse(await readFile(lockfile, "utf8"));
  expect(written.lockfileVersion).toBe(2);
  expect(written.skills.recorded.agents).toEqual(["universal", "claude"]);
  delete written.skills.legacy.agents;
  await writeFile(lockfile, JSON.stringify(written));
  const { root, run } = await checkout(origin, "agents-checkout");
  const lock = await readFile(join(root, "niksi-lock.json"), "utf8");

  const result = await run(root, "install", "--agent", "opencode", "--yes");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("Installed 2 skills (project).");
  expect(await isLink(join(root, ".claude", "skills", "recorded"))).toBe(true);
  expect(await isLink(join(root, ".agents", "skills", "recorded"))).toBe(true);
  expect(await isLink(join(root, ".opencode", "skills", "recorded"))).toBe(false);
  expect(await isLink(join(root, ".opencode", "skills", "legacy"))).toBe(true);
  expect(await isLink(join(root, ".claude", "skills", "legacy"))).toBe(false);
  expect(await readFile(join(root, "niksi-lock.json"), "utf8")).toBe(lock);
});

test("the next write rewrites a version 1 lockfile as version 2", async () => {
  const root = await project("v1-rewrite", "old", "new");
  await addLink(root, "./skills/old");
  const lockfile = join(root, "niksi-lock.json");
  const written = JSON.parse(await readFile(lockfile, "utf8"));
  delete written.skills.old.agents;
  await writeFile(lockfile, JSON.stringify({ ...written, lockfileVersion: 1 }));

  await addLink(root, "./skills/new");

  const rewritten = JSON.parse(await readFile(lockfile, "utf8"));
  expect(rewritten.lockfileVersion).toBe(2);
  expect(rewritten.skills.old).toEqual(written.skills.old);
  expect(rewritten.skills.new.agents).toEqual(["claude"]);
});

test("install says it ignores --agent when every link entry records its agents", async () => {
  const origin = await project("agent-ignored-origin", "recorded");
  await addLink(origin, "./skills/recorded");
  const { root, run } = await checkout(origin, "agent-ignored-checkout");

  const flagged = await run(root, "install", "--agent", "opencode", "--yes");

  expect(flagged.exitCode).toBe(0);
  expect(flagged.stderr).toContain(
    "Ignoring --agent. Every skill to restore records its destination.",
  );
  expect(await isLink(join(root, ".claude", "skills", "recorded"))).toBe(true);
  expect(await isLink(join(root, ".opencode", "skills", "recorded"))).toBe(false);

  const plain = await run(root, "install", "--yes");

  expect(plain.exitCode).toBe(0);
  expect(plain.stdout).not.toContain("--agent");
});

const policyCheckout = async (
  name: string,
  policy: string,
): Promise<{ root: string; run: RunCli }> => {
  const origin = await project(`${name}-origin`, "local");
  const repo = join(tmp, `${name}-source`);
  await makeSkill(repo, "remote");
  await makeSkill(repo, "other");
  await initRepo(repo);
  await commitAll(repo, "first");
  await addLink(origin, "./skills/local");
  await addLink(origin, pathToFileURL(repo).href, "remote", "other");
  const { root, run } = await checkout(origin, `${name}-checkout`);
  await writeFile(join(root, "niksi.json"), policy.replaceAll("<repo>", pathToFileURL(repo).href));
  return { root, run };
};

const nothingInstalled = async (root: string): Promise<void> => {
  for (const name of ["local", "remote", "other"]) {
    expect(await isLink(join(root, ".claude", "skills", name))).toBe(false);
  }
  expect(await lstat(join(root, ".niksi", "skills")).catch(() => null)).toBeNull();
};

test("install exits 1 and writes nothing when an entry's source breaks niksi.json", async () => {
  const { root, run } = await policyCheckout(
    "policy-denied",
    '{"policy":{"sources":{"github":["osrim"]}}}',
  );
  const lock = await readFile(join(root, "niksi-lock.json"), "utf8");

  const result = await run(root, "install", "--agent", "claude", "--yes");

  expect(result.exitCode).toBe(1);
  await nothingInstalled(root);
  expect(await readFile(join(root, "niksi-lock.json"), "utf8")).toBe(lock);
});

test("install restores every entry whose source niksi.json allows", async () => {
  const { root, run } = await policyCheckout(
    "policy-allowed",
    '{"minimumReleaseAge":7,"policy":{"sources":{"git":["<repo>"]}}}',
  );
  const lock = await readFile(join(root, "niksi-lock.json"), "utf8");

  const result = await run(root, "install", "--agent", "claude", "--yes");

  expect(result.exitCode).toBe(0);
  expect(await readFile(join(root, "niksi-lock.json"), "utf8")).toBe(lock);
  const listed = await run(root, "list", "--json");
  expect(listed.exitCode).toBe(0);
  const rows: { name: string }[] = JSON.parse(listed.stdout).skills;
  const skills = JSON.parse(lock).skills;
  expect(rows.map((row) => row.name).toSorted()).toEqual(["local", "other", "remote"]);
  for (const row of rows) {
    const link = join(root, ".claude", "skills", row.name);
    expect(await isLink(link)).toBe(true);
    expect(await readFile(join(link, "SKILL.md"), "utf8")).toContain(`name: ${row.name}`);
    expect(row).toMatchObject({ ...skills[row.name], modified: false, links: [link] });
  }
});

test("a disabled entry from a source that niksi.json does not allow doesn't stop install", async () => {
  const { root, run } = await policyCheckout("policy-disabled", '{"policy":{"sources":{}}}');
  const lockfile = join(root, "niksi-lock.json");
  const written = JSON.parse(await readFile(lockfile, "utf8"));
  written.skills.remote.disabled = true;
  written.skills.other.disabled = true;
  await writeFile(lockfile, JSON.stringify(written));

  const result = await run(root, "install", "--agent", "claude", "--yes");

  expect(result.exitCode).toBe(0);
  expect(await isLink(join(root, ".claude", "skills", "local"))).toBe(true);
  expect(await isLink(join(root, ".claude", "skills", "remote"))).toBe(false);
});

test.each([
  [
    "a key niksi doesn't know",
    '{"policy":{"requiredScope":"project"}}',
    "unknown key policy.requiredScope",
  ],
  ["JSON that doesn't parse", "{", "niksi.json: "],
  ["a negative cooldown", '{"minimumReleaseAge":-1}', "minimumReleaseAge"],
])("install exits 2 and writes nothing for a niksi.json with %s", async (_, policy, message) => {
  const { root, run } = await policyCheckout(`policy-invalid-${policy.length}`, policy);

  const result = await run(root, "install", "--agent", "claude", "--yes");

  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain(join(root, "niksi.json"));
  expect(result.stderr).toContain(message);
  await nothingInstalled(root);
});

test("install --frozen-lockfile exits 1 without a lockfile in either scope, and install without it exits 0", async () => {
  const root = await project("frozen-absent");

  const frozen = await runCli(root, "install", "--frozen-lockfile");

  expect(frozen.exitCode).toBe(1);
  expect(existsSync(join(root, "niksi-lock.json"))).toBe(false);
  expect(existsSync(join(root, ".niksi"))).toBe(false);
  const plain = await runCli(root, "install");
  expect(plain.exitCode).toBe(0);
  expect(plain.stdout).toContain("No lockfile at ~/frozen-absent/niksi-lock.json.");
  expect(plain.stdout).not.toContain("empty");
  expect((await runCli(root, "install", "-g", "--frozen-lockfile")).exitCode).toBe(1);
});

test("install --frozen-lockfile restores from a lockfile, and accepts one with no skills", async () => {
  const origin = await project("frozen-origin", "demo");
  await addLink(origin, "./skills/demo");
  const { root, run } = await checkout(origin, "frozen-checkout");

  const result = await run(root, "install", "--frozen-lockfile");

  expect(result.exitCode).toBe(0);
  expect(await isLink(join(root, ".claude", "skills", "demo"))).toBe(true);
  const empty = await project("frozen-empty");
  await writeFile(join(empty, "niksi-lock.json"), '{"lockfileVersion":2,"skills":{}}\n');
  expect((await runCli(empty, "install", "--frozen-lockfile")).exitCode).toBe(0);
});
