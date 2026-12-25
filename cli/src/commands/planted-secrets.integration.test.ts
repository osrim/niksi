import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { plantedSkills, showsPlanted, type PlantedSkill } from "../core/scan/test-planted.ts";
import type { Finding } from "../core/scan/index.ts";
import { parseFrontmatter } from "../core/skill/frontmatter.ts";
import { isSymlink } from "../core/skill/files.ts";
import { cliRunner, makeSkill, type RunCli } from "../test-cli.ts";
import { captureEnv } from "../test-env.ts";

let tmp: string;
let runCli: RunCli;
let planted: PlantedSkill[];
const restoreEnv = captureEnv("HOME", "NIKSI_HOME");
const ALL = ["--all", "-p", "--agent", "claude", "-y", "--dangerous-skip-critical-approval"];

// `add` finds a skill by its frontmatter, which a planted value can break.
const canInstall = ({ file }: PlantedSkill): boolean => {
  if (isSymlink(file.mode)) return false;
  if (file.path !== "SKILL.md") return true;
  try {
    return typeof parseFrontmatter(file.content.toString("utf8"))["name"] === "string";
  } catch {
    return false;
  }
};

const write = async (source: string, { name, file }: PlantedSkill): Promise<void> => {
  const path = join(source, name, file.path);
  await mkdir(dirname(path), { recursive: true });
  const text = file.content.toString("latin1").replace(/^name: .*$/mu, `name: ${name}`);
  await writeFile(path, file.path === "SKILL.md" ? Buffer.from(text, "latin1") : file.content);
};

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-planted-cli-test-")));
  process.env.HOME = tmp;
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  runCli = cliRunner(tmp);
  const usable = (await plantedSkills()).filter(canInstall);
  planted = [...new Map(usable.map((each) => [`${each.rule} ${each.secret}`, each])).values()];
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

// Left out is what the output shows beside findings, the frontmatter of a skill and the lines that
// changed, and the list of links, which shows whole addresses.
const findingsOf = (output: string): string =>
  output
    .replaceAll(/^<details>\n[^]*?^<\/details>$/gmu, "")
    .replaceAll(/^│ {2}(?:description:|allowed-tools:|[-+] ).*$/gmu, "")
    .replaceAll(/^- `external-url` .*$/gmu, "");

const showing = (output: string): string[] =>
  findingsOf(output)
    .split("\n")
    .filter((line) => showsPlanted(line));

test("add, audit, audit --json, and update --report show no planted secret in a finding", async () => {
  const [project, source] = [join(tmp, "project"), join(tmp, "source")];
  await mkdir(join(project, ".git"), { recursive: true });
  for (const { name } of planted) await makeSkill(source, name);
  const clean = await runCli(project, "add", source, ...ALL);
  expect(clean.exitCode).toBe(0);
  for (const skill of planted) await write(source, skill);

  const updated = await runCli(
    project,
    "update",
    "--all",
    "-y",
    "--dangerous-skip-critical-approval",
    "--report",
    "report.md",
  );
  const added = await runCli(project, "add", source, ...ALL, "-g");
  const audited = await runCli(project, "audit");
  const json = await runCli(project, "audit", "--json");

  const { skills } = JSON.parse(json.stdout) as { skills: { findings: Finding[] }[] };
  const found = skills.flatMap(({ findings }) => findings);
  expect(new Set(found.map(({ rule }) => rule)).size).toBeGreaterThan(40);
  expect({
    add: showing(added.stdout + added.stderr),
    audit: showing(audited.stdout + audited.stderr),
    update: showing(updated.stdout + updated.stderr),
    report: showing(await readFile(join(project, "report.md"), "utf8")),
    json: showing(
      JSON.stringify(
        found.filter(({ rule }) => rule !== "external-url"),
        null,
        1,
      ),
    ),
  }).toEqual({ add: [], audit: [], update: [], report: [], json: [] });
}, 60_000);
