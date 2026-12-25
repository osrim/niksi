import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cli, cliEnv } from "../test-cli.ts";

const SKILLS = 100;
const LONG = "word ".repeat(6_000).trim();
// More than a pipe holds, and less than the 128 KB that Linux allows for one argument.
const LONG_WORD = 100_000;

let tmp: string;
let project: string;

const nameOf = (index: number): string => `skill-${String(index).padStart(3, "0")}`;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-slow-reader-test-")));
  project = join(tmp, "project");
  await mkdir(join(project, ".git"), { recursive: true });
  for (let index = 0; index < SKILLS; index++) {
    const name = nameOf(index);
    const long = join(project, "long", name);
    await mkdir(long, { recursive: true });
    await writeFile(join(long, "SKILL.md"), `---\nname: ${name}\ndescription: ${LONG}\n---\n`);
    const wide = join(project, "wide", name);
    await mkdir(wide, { recursive: true });
    await writeFile(join(wide, "SKILL.md"), `---\nname: ${name}\ndescription: test\n---\n`);
    for (let file = 0; file < 12; file++) {
      await writeFile(join(wide, `${"a-long-file-name-".repeat(8)}${file}.md`), "text\n");
    }
  }
});

afterAll(() => rm(tmp, { recursive: true, force: true }));

// The reader starts late, so a pipe fills up long before the run ends.
const readLate = async (
  ...args: string[]
): Promise<{ exitCode: number; stdout: string; stderr: string }> => {
  const child = Bun.spawn(
    [
      "sh",
      "-c",
      `{ "$@"; echo "exit $?" >&2; } | { sleep 2; cat; }`,
      "sh",
      process.execPath,
      cli,
      ...args,
    ],
    { cwd: project, env: cliEnv(tmp), stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode: Number(/exit (\d+)\n$/u.exec(stderr)?.[1]), stdout, stderr };
};

test("the list of add without a terminal reaches a slow reader whole, and the run exits 2", async () => {
  const { exitCode, stdout, stderr } = await readLate("add", "./long", "-p", "--agent", "claude");

  expect(exitCode).toBe(2);
  expect(stderr).toContain("nik add needs to know which skills");
  expect(stdout.length).toBeGreaterThan(2_900_000);
  const rows = stdout.split("\n").filter((line) => line.startsWith("│    skill-"));
  expect(rows).toHaveLength(SKILLS);
  expect(rows.at(-1) === `│    ${nameOf(SKILLS - 1)}  ${LONG}`).toBeTrue();
  expect(stdout).toEndWith("└  Stopped.\n\n");
});

test("the list of add --list reaches a slow reader whole, and the run exits 0", async () => {
  const { exitCode, stdout } = await readLate("add", "./long", "--list");

  expect(exitCode).toBe(0);
  const rows = stdout.split("\n").filter((line) => line.startsWith("│    skill-"));
  expect(rows).toHaveLength(SKILLS);
  expect(rows.at(-1) === `│    ${nameOf(SKILLS - 1)}  ${LONG}`).toBeTrue();
  expect(stdout).toEndWith("`.\n\n");
});

test("a long error reaches a slow reader whole", async () => {
  const child = Bun.spawn(
    ["sh", "-c", '"$@" 2>&1 >/dev/null | { sleep 2; cat; }', "sh", process.execPath, cli].concat([
      "add",
      "./long",
      `nope-${"x".repeat(LONG_WORD)}`,
      "-p",
      "--agent",
      "claude",
    ]),
    { cwd: project, env: cliEnv(tmp), stdout: "pipe", stderr: "ignore" },
  );
  const stderr = await new Response(child.stdout).text();

  expect(stderr.length).toBeGreaterThan(LONG_WORD);
  expect(stderr.trimEnd()).toEndWith(nameOf(SKILLS - 1));
});

test("the review of a preview run reaches a slow reader whole, and the run exits 2", async () => {
  const flags = ["--all", "-p", "--agent", "claude", "--verbose"];
  const { exitCode, stdout, stderr } = await readLate("add", "./wide", ...flags);

  expect(exitCode).toBe(2);
  expect(stderr).toContain("nik add needs confirmation");
  expect(stdout.length).toBeGreaterThan(130_000);
  expect(stdout).toContain(`${nameOf(SKILLS - 1)}`);
  expect(stdout).toContain("100 skills to .claude/skills");
  expect(stdout).toEndWith("└  Stopped.\n\n");
});
