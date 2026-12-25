import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { $ } from "bun";
import {
  cliRunner,
  commitAll,
  initRepo,
  makeSkill,
  tagHead,
  terminalRunner,
  type RunCli,
  type RunTerminal,
} from "../test-cli.ts";
import { captureEnv } from "../test-env.ts";

const PLACEMENTS = {
  link: { flags: ["--agent", "claude"], dir: join(".niksi", "skills") },
  "agent copy": { flags: ["--copy", "--agent", "claude"], dir: join(".claude", "skills") },
  "path copy": { flags: ["--copy", "--path", "vendor"], dir: "vendor" },
} as const;
type PlacementName = keyof typeof PLACEMENTS;
const NAMES = Object.keys(PLACEMENTS) as PlacementName[];

type Pulled = "v1" | "v2" | "without" | "disabled" | "none";

let tmp: string;
let runCli: RunCli;
let runTerminal: RunTerminal;
const lockfiles = {} as Record<PlacementName, Record<Pulled, string>>;
const restoreEnv = captureEnv("HOME", "NIKSI_HOME");

const succeed = async (root: string, ...args: string[]): Promise<string> => {
  const result = await runCli(root, ...args);
  if (result.exitCode !== 0) throw new Error(`${args.join(" ")}\n${result.stdout}${result.stderr}`);
  return result.stdout;
};

const lockfile = (root: string): string => join(root, "niksi-lock.json");
const recordFile = (root: string): string => join(root, ".niksi", "installed.json");

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-pull-cli-test-")));
  process.env.HOME = tmp;
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  runCli = cliRunner(tmp);
  runTerminal = terminalRunner(tmp);

  const repo = join(tmp, "source");
  const release = async (tag: string): Promise<void> => {
    for (const name of ["alpha", "bravo"]) await makeSkill(repo, name, `${name} ${tag}\n`);
    await commitAll(repo, tag);
    await tagHead(repo, tag);
  };
  await mkdir(repo);
  await initRepo(repo);
  await release("v1.0.0");
  const author = (name: PlacementName): string => join(tmp, `author ${name}`);
  for (const name of NAMES) {
    await mkdir(join(author(name), ".git"), { recursive: true });
    const { flags } = PLACEMENTS[name];
    await succeed(author(name), "add", pathToFileURL(repo).href, "--all", "-p", ...flags, "-y");
    lockfiles[name] = { v1: await readFile(lockfile(author(name)), "utf8") } as never;
  }
  await release("v1.1.0");
  for (const name of NAMES) {
    const root = author(name);
    const saved = lockfiles[name];
    const save = async (key: Pulled): Promise<void> => {
      saved[key] = await readFile(lockfile(root), "utf8");
    };
    await succeed(root, "update", "--all", "-p", "-y");
    await save("v2");
    await succeed(root, "disable", "bravo", "-p", "-y");
    await save("disabled");
    await succeed(root, "remove", "bravo", "-p", "-y");
    await save("without");
    await succeed(root, "remove", "alpha", "-p", "-y");
    await save("none");
  }
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const pull = (root: string, placement: PlacementName, version: Pulled): Promise<void> =>
  writeFile(lockfile(root), lockfiles[placement][version]);

const checkout = async (
  name: string,
  placement: PlacementName,
  version: Pulled = "v1",
): Promise<string> => {
  const root = join(tmp, name);
  await mkdir(join(root, ".git"), { recursive: true });
  await pull(root, placement, version);
  await succeed(root, "install");
  return root;
};

const skillMd = (root: string, placement: PlacementName, name: string): string =>
  join(root, PLACEMENTS[placement].dir, name, "SKILL.md");

const bodies = (root: string, placement: PlacementName): Promise<string[]> =>
  Promise.all(
    ["alpha", "bravo"].map(async (name) => {
      const text = await readFile(skillMd(root, placement, name), "utf8").catch(() => "absent");
      return text.trimEnd().split("\n").at(-1)!;
    }),
  );

test.each(NAMES)(
  "install updates an unedited %s after a pull, and undoes it",
  async (placement) => {
    const root = await checkout(`move ${placement}`, placement);
    await pull(root, placement, "v2");

    const moved = await runCli(root, "install");

    expect(moved.exitCode).toBe(0);
    expect(moved.stderr).toBe("");
    expect(await bodies(root, placement)).toEqual(["alpha v1.1.0", "bravo v1.1.0"]);
    expect(await readFile(lockfile(root), "utf8")).toBe(lockfiles[placement].v2);
    expect(moved.stdout).toContain("2 skills in place: 2 written, 0 already present");
    expect(moved.stdout).toContain("v1.0.0 → v1.1.0: alpha, bravo");

    await pull(root, placement, "v1");
    const undone = await runTerminal(root, [], "install");

    expect(undone.exitCode).toBe(0);
    expect(undone.stdout).not.toContain("modified since install");
    expect(await bodies(root, placement)).toEqual(["alpha v1.0.0", "bravo v1.0.0"]);
  },
);

test.each(NAMES)("install removes an unedited %s that a pull dropped", async (placement) => {
  const root = await checkout(`drop ${placement}`, placement, "v2");
  await pull(root, placement, "without");

  const result = await runCli(root, "install");

  expect(result.exitCode).toBe(0);
  expect(await bodies(root, placement)).toEqual(["alpha v1.1.0", "absent"]);
  expect(existsSync(join(root, ".claude", "skills", "bravo"))).toBe(false);
  expect(await readFile(lockfile(root), "utf8")).toBe(lockfiles[placement].without);
  expect(result.stdout).toContain("Removed 1 skill that niksi-lock.json no longer has: bravo");
  expect(result.stdout.trimEnd().split("\n").at(-1)).toContain("Installed 1 skill (project).");

  expect(await succeed(root, "install")).not.toContain("bravo");
});

test.each(NAMES)("install removes an unedited %s that a pull disabled", async (placement) => {
  const root = await checkout(`disabled ${placement}`, placement, "v2");
  await pull(root, placement, "disabled");

  const result = await runCli(root, "install");

  expect(result.exitCode).toBe(0);
  expect(await bodies(root, placement)).toEqual(["alpha v1.1.0", "absent"]);
  expect(existsSync(join(root, ".claude", "skills", "bravo"))).toBe(false);
  expect(result.stdout).toContain("Removed 1 skill that niksi-lock.json disables: bravo");

  await succeed(root, "enable", "bravo", "-p", "-y");
  expect(await bodies(root, placement)).toEqual(["alpha v1.1.0", "bravo v1.1.0"]);
});

test.each(NAMES)("install keeps a dropped %s with edits and names it", async (placement) => {
  const root = await checkout(`keep ${placement}`, placement, "v2");
  await writeFile(skillMd(root, placement, "bravo"), "my edit\n");
  await pull(root, placement, "without");

  for (const flags of [[], ["--yes"]]) {
    const result = await runCli(root, "install", ...flags);

    expect(result.exitCode).toBe(0);
    expect(await bodies(root, placement)).toEqual(["alpha v1.1.0", "my edit"]);
    expect(result.stdout).toContain(
      "Kept 1 edited skill that niksi-lock.json no longer has: bravo",
    );
    expect(result.stdout).toContain(join(PLACEMENTS[placement].dir, "bravo"));
    expect(result.stdout).not.toContain("Removed");
  }
  if (placement === "link") {
    expect(existsSync(join(root, ".claude", "skills", "bravo", "SKILL.md"))).toBe(true);
  }
});

test("install removes the last skill when a pull empties the lockfile", async () => {
  const root = await checkout("empties", "link", "without");
  await pull(root, "link", "none");

  const result = await runCli(root, "install");

  expect(result.exitCode).toBe(0);
  expect(await bodies(root, "link")).toEqual(["absent", "absent"]);
  expect(result.stdout).toContain("Removed 1 skill that niksi-lock.json no longer has: alpha");
  expect(result.stdout.trimEnd().split("\n").at(-1)).toContain("Nothing to install.");
});

test("install removes nothing when niksi-lock.json is absent", async () => {
  const root = await checkout("no-lockfile", "link");
  await rm(lockfile(root));

  expect((await runCli(root, "install")).exitCode).toBe(0);

  expect(await bodies(root, "link")).toEqual(["alpha v1.0.0", "bravo v1.0.0"]);
});

test.each(NAMES)("install asks about real edits in a %s after a pull", async (placement) => {
  const root = await checkout(`edits ${placement}`, placement);
  await writeFile(skillMd(root, placement, "alpha"), "my edit\n");
  await pull(root, placement, "v2");

  const piped = await runCli(root, "install");

  expect(piped.exitCode).toBe(1);
  expect(await bodies(root, placement)).toEqual(["my edit", "bravo v1.1.0"]);
  expect(piped.stdout).toContain("Kept your edits (1)\n│    alpha: modified since install");

  const asked = await runTerminal(
    root,
    [{ on: "Restore 1 modified skill from the source?", send: "\r" }],
    "install",
  );
  expect(asked.exitCode).toBe(1);
  expect(await bodies(root, placement)).toEqual(["my edit", "bravo v1.1.0"]);
});

test.each(NAMES)("without a record, install treats an old %s as an edit", async (placement) => {
  const root = await checkout(`no record ${placement}`, placement);
  await rm(recordFile(root));
  await pull(root, placement, "v2");

  const kept = await runCli(root, "install");

  expect(kept.exitCode).toBe(1);
  expect(await bodies(root, placement)).toEqual(["alpha v1.0.0", "bravo v1.0.0"]);
  expect(kept.stdout).toContain("Kept your edits (2)");

  await pull(root, placement, "without");
  expect(await succeed(root, "install", "--yes")).not.toContain("bravo");
  expect(await bodies(root, placement)).toEqual(["alpha v1.1.0", "bravo v1.0.0"]);

  await pull(root, placement, "none");
  await succeed(root, "install");
  expect(await bodies(root, placement)).toEqual(["absent", "bravo v1.0.0"]);
});

test("a committed record deletes nothing that niksi did not write in this checkout", async () => {
  const from = await checkout("planter", "agent copy", "v2");
  const root = join(tmp, "planted");
  await mkdir(join(root, ".git"), { recursive: true });
  await makeSkill(join(root, ".claude", "skills"), "bravo", "bravo v1.1.0\n");
  await mkdir(join(root, ".niksi"));
  await writeFile(recordFile(root), await readFile(recordFile(from)));
  await pull(root, "agent copy", "without");

  const result = await runCli(root, "install");

  expect(result.exitCode).toBe(0);
  expect(await bodies(root, "agent copy")).toEqual(["alpha v1.1.0", "bravo v1.1.0"]);
  expect(result.stdout).toContain("Kept 1 skill that niksi-lock.json no longer has: bravo");
  expect(await succeed(root, "install")).not.toContain("bravo");
});

test("a .niksi folder that links to another project costs that project nothing", async () => {
  const other = await checkout("neighbour", "link", "v2");
  const before = await readFile(recordFile(other), "utf8");
  const root = join(tmp, "linked-folder");
  await mkdir(join(root, ".git"), { recursive: true });
  await symlink("../neighbour/.niksi", join(root, ".niksi"));
  await pull(root, "link", "none");

  expect((await runCli(root, "install")).exitCode).toBe(0);

  expect(await bodies(other, "link")).toEqual(["alpha v1.1.0", "bravo v1.1.0"]);
  expect(await readFile(recordFile(other), "utf8")).toBe(before);
});

test("remove, disable, and update do not call an old copy an edit", async () => {
  for (const command of ["remove", "disable", "update"]) {
    const root = await checkout(`stale ${command}`, "link");
    await pull(root, "link", "v2");
    const result = await runCli(root, command, "--all", "-p", "-y");
    expect(result.exitCode).toBe(0);
    expect(result.stderr).not.toContain("modified since install");
  }
});

test("the record stays out of git status, and a kept link stays hidden", async () => {
  const root = join(tmp, "real-git");
  await mkdir(root);
  await initRepo(root);
  const status = (): Promise<string> => $`git -C ${root} status --porcelain`.text();
  await pull(root, "path copy", "v2");
  await succeed(root, "install");
  await commitAll(root, "copies");
  await succeed(root, "install");
  expect(existsSync(recordFile(root))).toBe(true);
  expect(await status()).toBe("");

  await succeed(root, "remove", "--all", "-p", "-y");
  await pull(root, "link", "v2");
  await succeed(root, "install");
  await commitAll(root, "links");
  await writeFile(skillMd(root, "link", "bravo"), "my edit\n");
  await pull(root, "link", "without");
  expect(await succeed(root, "install")).not.toContain("from Git");
  expect(await status()).toBe(" M niksi-lock.json\n");

  await rm(join(root, ".niksi", "skills", "bravo"), { recursive: true });
  const removed = await succeed(root, "install");
  expect(removed).toContain("Removed 1 skill that niksi-lock.json no longer has: bravo");
  expect(removed).not.toContain("from Git");
  expect(await status()).toBe(" M niksi-lock.json\n");
});

test("install keeps an adopted skill that a pull dropped", async () => {
  const root = join(tmp, "adopted");
  await mkdir(join(root, ".git"), { recursive: true });
  await makeSkill(join(root, ".claude", "skills"), "bravo", "by hand\n");
  await succeed(root, "adopt", "--all", "-p", "-y");
  expect(existsSync(recordFile(root))).toBe(true);
  await pull(root, "agent copy", "none");

  const result = await runCli(root, "install");

  expect(result.exitCode).toBe(0);
  expect(await bodies(root, "agent copy")).toEqual(["absent", "by hand"]);
  expect(result.stdout).toContain("Kept 1 skill that niksi-lock.json no longer has: bravo");
});
