import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  githubToken,
  KEY_BODY,
  keyBlock,
  leaks,
  longJwt,
  noise,
  wrapped,
} from "../core/scan/test-secrets.ts";
import { cliRunner, commitAll, initRepo, makeSkill, tagHead } from "../test-cli.ts";
import { captureEnv } from "../test-env.ts";

type Files = Record<string, string>;

interface Case {
  skill: string;
  secrets: string[];
  before: Files;
  after: Files;
}

const NONE: Files = { "note.md": "plain words\n" };

// The secret is added to one skill and removed from another, so both sides of the diff hold one.
const bothSides = (
  skill: string,
  make: (label: string) => string,
  files: (secret: string) => Files,
): Case[] => {
  const [added, removed] = [make(`${skill} added`), make(`${skill} removed`)];
  return [
    {
      skill: `${skill}-added`,
      secrets: [added],
      before: NONE,
      after: { ...NONE, ...files(added) },
    },
    {
      skill: `${skill}-removed`,
      secrets: [removed],
      before: { ...NONE, ...files(removed) },
      after: NONE,
    },
  ];
};

const bearer = (label: string): string => ["tok", "_", noise(label, 24)].join("");
const keyBody = (label: string): string => noise(label, 72);
// Split after 3, 6, and 9 characters, two of its first three groups read as words.
const wordyKeyBody = (label: string): string => KEY_BODY.slice(0, 9) + noise(label, 61);

const KEY_ROWS = wrapped(noise("excluded key", 15 * 40), 40);
const NEW_ROW = noise("excluded key, new row", 40);
const LONGER_VALUE = noise("longer value", 24);
const [KEPT_NAME, ADDED_NAME] = [githubToken("kept name"), githubToken("added name")];
const [OLD_NAME, NEW_NAME] = [githubToken("old name"), githubToken("new name")];

const CASES: Case[] = [
  ...bothSides("header-three-lines", bearer, (secret) => ({
    "a.yml": `Authorization:\n  Bearer\n    ${secret}\n`,
  })),
  ...bothSides("header-blank-line", bearer, (secret) => ({
    "a.yml": `Authorization: Bearer\n\n  ${secret}\n`,
  })),
  ...bothSides("key-wrapped-at-12", keyBody, (secret) => ({ key: keyBlock(wrapped(secret, 12)) })),
  ...bothSides("key-in-words", wordyKeyBody, (secret) => ({
    key: keyBlock([
      secret.slice(0, 3),
      `${secret.slice(3, 6)} ${secret.slice(6, 9)} ${secret.slice(9)}`,
    ]),
  })),
  ...bothSides("url-long-scheme", bearer, (secret) => ({
    "a.txt": `${"a".repeat(42)}://reader:${secret}@host.dev/db\n`,
  })),
  ...bothSides("url-after-url", bearer, (secret) => ({
    "a.json": `["https://m.invalid/list?page=1","https://m.invalid/get?token=${secret}"]\n`,
  })),
  ...bothSides("header-after-header", bearer, (secret) => ({
    "a.txt": `X-Api-Key:\nAuthorization: Bearer ${secret}\n`,
  })),
  ...bothSides("file-name", githubToken, (secret) => ({ [secret]: "x\n" })),
  ...bothSides("folder-name", githubToken, (secret) => ({ [`docs/${secret}/a.md`]: "x\n" })),
  ...bothSides("script-name", githubToken, (secret) => ({
    [`${secret}.sh`]: "#!/bin/sh\necho x\n",
  })),
  ...bothSides(
    "long-jwt",
    (label) => longJwt(label, 2100),
    (secret) => ({
      "a.md": `${"x".repeat(4400)} ${secret}\n`,
    }),
  ),
  {
    skill: "renamed-file",
    secrets: [OLD_NAME, NEW_NAME],
    before: { [OLD_NAME]: "one\ntwo\nthree\n" },
    after: { [NEW_NAME]: "one\ntwo\nthree\n" },
  },
  {
    skill: "renamed-to-longer-value",
    secrets: [LONGER_VALUE],
    before: { "bundle?token=prefix": "one\ntwo\nthree\n" },
    after: { [`bundle?token=prefix${LONGER_VALUE}`]: "one\ntwo\nthree\n" },
  },
  {
    skill: "renamed-to-two-tokens",
    secrets: [KEPT_NAME, ADDED_NAME],
    before: { [KEPT_NAME]: "one\ntwo\nthree\n" },
    after: { [`${KEPT_NAME}.${ADDED_NAME}`]: "one\ntwo\nthree\n" },
  },
  {
    skill: "excluded-file",
    secrets: [...KEY_ROWS, NEW_ROW],
    before: { ...NONE, "node_modules/lib/config": keyBlock(KEY_ROWS) },
    after: { ...NONE, "node_modules/lib/config": keyBlock(KEY_ROWS.with(7, NEW_ROW)) },
  },
];

let tmp: string;
let shown: { screen: string; report: string };
const restoreEnv = captureEnv("HOME", "NIKSI_HOME");

const writeSkills = async (repo: string, side: "before" | "after"): Promise<void> => {
  for (const { skill, [side]: files } of CASES) {
    await rm(join(repo, skill), { recursive: true, force: true });
    await makeSkill(repo, skill);
    for (const [path, content] of Object.entries(files)) {
      const file = join(repo, skill, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
      if (content.startsWith("#!")) await chmod(file, 0o755);
    }
  }
};

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-update-secrets-test-")));
  process.env.HOME = tmp;
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  const runCli = cliRunner(tmp);
  const [repo, project] = [join(tmp, "source"), join(tmp, "project")];
  await mkdir(join(project, ".git"), { recursive: true });
  await mkdir(repo);
  await initRepo(repo);
  await writeSkills(repo, "before");
  await commitAll(repo, "one");
  await tagHead(repo, "v1.0.0");
  const added = await runCli(
    project,
    "add",
    pathToFileURL(repo).href,
    "--all",
    "-p",
    "--agent",
    "claude",
    "-y",
  );
  expect(added.exitCode).toBe(0);
  await writeSkills(repo, "after");
  await commitAll(repo, "two");
  await tagHead(repo, "v1.1.0");

  const updated = await runCli(project, "update", "--all", "-y", "--report", "report.md");

  expect(updated.exitCode).toBe(0);
  shown = {
    screen: updated.stdout + updated.stderr,
    report: await readFile(join(project, "report.md"), "utf8"),
  };
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

// The inputs stay out of the test names, so no synthetic secret reaches the test output.
test.each(CASES.map((entry) => [entry.skill, entry] as const))(
  "%s: no part of the secret is on the screen or in the report",
  (skill, { secrets }) => {
    expect(shown.screen).toContain(`${skill}: v1.0.0 → v1.1.0`);
    expect(shown.report).toContain(`#### \`${skill}\``);
    const found = (text: string): number => secrets.flatMap((secret) => leaks(secret, text)).length;
    expect({ screen: found(shown.screen), report: found(shown.report) }).toEqual({
      screen: 0,
      report: 0,
    });
  },
);
