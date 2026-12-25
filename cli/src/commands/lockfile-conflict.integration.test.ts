import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { $ } from "bun";
import { cliRunner, commitAll, initRepo, makeSkill, type RunCli } from "../test-cli.ts";

let tmp: string;
let source: string;
let runCli: RunCli;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-conflict-cli-test-")));
  runCli = cliRunner(tmp);
  const repo = join(tmp, "source");
  await mkdir(repo);
  await initRepo(repo);
  for (const name of ["alpha", "bravo", "charlie"]) await makeSkill(repo, name);
  await commitAll(repo, "skills");
  source = pathToFileURL(repo).href;
});

afterAll(() => rm(tmp, { recursive: true, force: true }));

const add = async (root: string, skill: string): Promise<void> => {
  const result = await runCli(root, "add", source, skill, "-p", "--agent", "claude", "-y");
  if (result.exitCode !== 0) throw new Error(result.stdout + result.stderr);
  await $`git add niksi-lock.json`.cwd(root).quiet();
  await $`git commit -m ${skill}`.cwd(root).quiet();
};

const mergeTwoAdds = async (style: string): Promise<{ root: string; file: string }> => {
  const root = join(tmp, style);
  await mkdir(root);
  await initRepo(root);
  await add(root, "alpha");
  await $`git switch -c theirs`.cwd(root).quiet();
  await add(root, "charlie");
  await $`git switch -`.cwd(root).quiet();
  await add(root, "bravo");
  const merge = await $`git -c merge.conflictStyle=${style} merge theirs`
    .cwd(root)
    .quiet()
    .nothrow();
  expect(merge.exitCode).toBe(1);
  return { root, file: join(root, "niksi-lock.json") };
};

const READERS = [
  ["list"],
  ["list", "--json"],
  ["install"],
  ["install", "--frozen-lockfile"],
  ["update"],
  ["update", "--check"],
  ["update", "--check", "--json"],
  ["audit"],
  ["audit", "--json"],
  ["add", "SOURCE", "alpha", "--agent", "claude", "-y"],
  ["adopt", "-y"],
  ["remove", "alpha", "-y"],
  ["disable", "alpha"],
  ["enable", "alpha"],
  ["prune", "-y"],
];

const REST_OF_ENTRY = `      "track": "auto",
      "agents": [
        "claude"
      ]
    },
`;

// The merge style leaves the lines that both entries share below the conflict, so the first entry
// needs them too. The diff3 style keeps them on each side.
test.each([
  ["merge", REST_OF_ENTRY],
  ["diff3", ""],
])(
  "a %s conflict stops every command, and a hand merge installs both skills",
  async (style, missingLines) => {
    const { root, file } = await mergeTwoAdds(style);
    const conflicted = await readFile(file, "utf8");
    expect(conflicted).toContain("\n<<<<<<< ");
    expect(conflicted.includes("\n||||||| ")).toBe(style === "diff3");

    const results = await Promise.all(
      READERS.map((args) => runCli(root, ...args.map((arg) => (arg === "SOURCE" ? source : arg)))),
    );
    expect(results.map(({ exitCode, stdout }) => ({ exitCode, stdout }))).toEqual(
      READERS.map(() => ({ exitCode: 1, stdout: "" })),
    );
    expect(await readFile(file, "utf8")).toBe(conflicted);

    await writeFile(
      file,
      conflicted.replace(/^(?:<{7}|\|{7}|>{7}) .*\n/gmu, "").replace(/^={7}\n/mu, missingLines),
    );

    expect((await runCli(root, "install")).exitCode).toBe(0);
    const listed = JSON.parse((await runCli(root, "list", "--json")).stdout) as {
      skills: { name: string }[];
    };
    expect(listed.skills.map(({ name }) => name)).toEqual(["alpha", "bravo", "charlie"]);
    for (const name of ["alpha", "bravo", "charlie"]) {
      expect(existsSync(join(root, ".claude", "skills", name, "SKILL.md"))).toBe(true);
    }
  },
);
