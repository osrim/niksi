import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliRunner, terminalRunner, type RunCli } from "../test-cli.ts";

const HOME_PAGE = `Install, review, and update agent skills.

Start
  nik add owner/repo        Pick skills from a repository
  nik adopt                 Bring in skills you already have
  nik install               Get the skills in this project's niksi-lock.json

Keep up
  nik list                  See what you have
  nik update                Review and take updates
  nik audit                 Scan what you have again

Change
  nik remove, disable, enable, prune

nik <command> --help      Options and examples
nik completion <shell>    Complete commands with Tab
github.com/osrim/niksi    Docs
`;

const LEFT_OUT = [
  "help", // the page names `nik <command> --help`, which prints the same text
  "uninstall", // alias of remove
  "upgrade", // alias of update
];

let tmp: string;
let runCli: RunCli;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-help-cli-test-")));
  runCli = cliRunner(tmp);
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const commandNames = async (): Promise<string[]> => {
  const { stdout } = await runCli(tmp, "completion", "fish");
  return [...stdout.matchAll(/ -n __nik_needs_command -a (\S+)/gu)].map((match) => match[1]!);
};

const runAt = (columns: number, ...args: string[]) =>
  terminalRunner(tmp, {}, columns)(tmp, [], ...args);

const linesOf = (output: string): string[] => output.trimEnd().split(/\r?\n/u);

const wordsOf = (output: string): string[] =>
  output
    .replace(/ \\\r?\n/gu, " ")
    .trim()
    .split(/\s+/u);

test.each([[[]], [["--help"]], [["-h"]], [["help"]]])(
  "nik %j prints the home page and exits 0",
  async (args) => {
    const result = await runCli(tmp, ...args);

    expect(result).toEqual({ exitCode: 0, stdout: HOME_PAGE, stderr: "" });
  },
);

test("the home page names every command, except the ones left out on purpose", async () => {
  const names = await commandNames();
  const { stdout } = await runCli(tmp);
  const shown = [...stdout.matchAll(/^ *nik ([^\s,]+(?:, [^\s,]+)*)/gmu)].flatMap((row) =>
    row[1]!.split(", "),
  );

  expect(names).toContain("add");
  expect(names.filter((name) => !shown.includes(name)).toSorted()).toEqual(LEFT_OUT);
});

test("the home page fits 80 by 24 with the command and the next prompt", async () => {
  const lines = linesOf((await runAt(80)).stdout);

  expect(lines.length + 2).toBeLessThanOrEqual(24);
  expect(lines).toEqual(HOME_PAGE.trimEnd().split("\n"));
});

test.each([[80], [60], [40]])("at %d columns, no word of any help page breaks", async (columns) => {
  for (const args of [[], ...(await commandNames()).map((name) => [name, "--help"])]) {
    const [shown, piped] = await Promise.all([runAt(columns, ...args), runCli(tmp, ...args)]);

    expect(shown.exitCode).toBe(0);
    const tooWide = linesOf(shown.stdout).filter((line) => Bun.stringWidth(line) > columns);
    expect(tooWide).toEqual([]);
    expect(wordsOf(shown.stdout)).toEqual(wordsOf(piped.stdout));
  }
});

test("piped help keeps each option on one line, whatever COLUMNS says", async () => {
  const wide = await cliRunner(tmp, { COLUMNS: "200" })(tmp, "add", "--help");
  const narrow = await cliRunner(tmp, { COLUMNS: "40" })(tmp, "add", "--help");

  expect(narrow.stdout).toBe(wide.stdout);
  expect(narrow.stdout).toMatch(/^ {2}--agent <id> .* Repeatable *$/mu);
});
