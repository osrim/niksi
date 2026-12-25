import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { $ } from "bun";
import { integrityOf, integrityOfDir } from "../skill/integrity.ts";
import { commitAll, initRepo, tagHead } from "../../test-cli.ts";
import { captureEnv } from "../../test-env.ts";
import { GitSource } from "./git-source.ts";

let tmp: string;
let repo: string;
const LARGE_FILE = Buffer.alloc(70 * 1024, "x");
const SUPPORTING_FILE_COUNT = 70;

// niksi passes -C on every git call; the children git spawns do not.
const skiGitProcesses = async (trace: string): Promise<number> => {
  const events = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { event?: string; argv?: string[] });
  return events.filter((event) => event.event === "start" && event.argv?.[1] === "-C").length;
};

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "niksi-git-source-test-"));
  process.env.XDG_CACHE_HOME = join(tmp, "cache");

  repo = join(tmp, "repo");
  await mkdir(join(repo, "pstack", "skills", "tdd"), { recursive: true });
  await mkdir(join(repo, "pstack", "single"), { recursive: true });
  await writeFile(join(repo, "pstack", "skills", "tdd", "SKILL.md"), "---\nname: tdd\n---\n");
  await writeFile(join(repo, "pstack", "single", "SKILL.md"), "single\n");
  await writeFile(join(repo, "pstack", "single", "café.txt"), "café\n");
  await writeFile(join(repo, "pstack", "single", 'tab\t"quote".txt'), "tab\n");
  await Promise.all([
    writeFile(join(repo, "pstack", "skills", "tdd", "large.bin"), LARGE_FILE),
    ...Array.from({ length: SUPPORTING_FILE_COUNT }, (_, index) =>
      writeFile(
        join(repo, "pstack", "skills", "tdd", `note-${index.toString().padStart(2, "0")}.txt`),
        `note ${index}\n`,
      ),
    ),
  ]);
  await $`git -C ${repo} init -q -b main --template=`.quiet();
  await $`git -C ${repo} config uploadpack.allowFilter true`.quiet();
  await $`git -C ${repo} add -A`.quiet();
  await $`git -C ${repo} -c commit.gpgsign=false -c user.email=t@t -c user.name=t commit -q -m init`.quiet();
  const gitlinkTarget = (await $`git -C ${repo} rev-parse HEAD`.text()).trim();
  await $`git -C ${repo} update-index --add --cacheinfo 160000,${gitlinkTarget},pstack/skills/tdd/vendor`.quiet();
  await $`git -C ${repo} -c commit.gpgsign=false -c user.email=t@t -c user.name=t commit -q -m gitlink`.quiet();
  await $`git -C ${repo} branch release/1.0`.quiet();
  await $`git -C ${repo} branch side`.quiet();
  await $`git -C ${repo} -c tag.gpgsign=false -c user.email=t@t -c user.name=t tag -a v1.2.0 -m release`.quiet();
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

test("the default branch splits off the subtree without becoming a ref", async () => {
  expect(await new GitSource(repo).splitTree(["main", "pstack"])).toEqual({ dir: "pstack" });
  expect(await new GitSource(repo).splitTree(["main"])).toEqual({ dir: "" });
});

test("a topic branch is a choice, so it stays a ref", async () => {
  expect(await new GitSource(repo).splitTree(["side", "pstack"])).toEqual({
    ref: "side",
    dir: "pstack",
  });
});

test("a slashed branch is found because the longest ref wins", async () => {
  expect(await new GitSource(repo).splitTree(["release", "1.0", "pstack"])).toEqual({
    ref: "release/1.0",
    dir: "pstack",
  });
});

test("a tag splits like a branch", async () => {
  expect(await new GitSource(repo).splitTree(["v1.2.0", "pstack"])).toEqual({
    ref: "v1.2.0",
    dir: "pstack",
  });
});

test("a raw URL's full ref splits to its name and stays a ref on the default branch", async () => {
  const source = new GitSource(repo);
  expect(await source.splitTree(["release", "1.0", "pstack"], "heads")).toEqual({
    ref: "release/1.0",
    dir: "pstack",
  });
  expect(await source.splitTree(["main", "pstack"], "heads")).toEqual({
    ref: "main",
    dir: "pstack",
  });
  expect(await source.splitTree(["v1.2.0", "pstack"], "tags")).toEqual({
    ref: "v1.2.0",
    dir: "pstack",
  });
  expect(await source.splitTree(["v1.2.0", "pstack"], "heads")).toEqual({ dir: "v1.2.0/pstack" });
});

test("refs that share a name resolve by the namespace a raw URL names", async () => {
  const clash = join(tmp, "clash");
  await $`git clone -q ${repo} ${clash}`.quiet();
  await $`git -C ${clash} -c tag.gpgsign=false tag clash HEAD~1`.quiet();
  await $`git -C ${clash} branch clash HEAD`.quiet();
  await $`git -C ${clash} branch refs/heads/clash HEAD~1`.quiet();
  const source = new GitSource(clash);
  const commit = async (ref: string | undefined) => (await source.resolve(ref)).commit;
  const tagged = (await $`git -C ${clash} rev-parse HEAD~1`.text()).trim();
  const head = (await $`git -C ${clash} rev-parse HEAD`.text()).trim();

  const tag = await source.splitTree(["clash", "pstack"], "tags");
  expect(tag).toEqual({ ref: "refs/tags/clash", dir: "pstack" });
  expect(await commit(tag.ref)).toBe(tagged);
  const branch = await source.splitTree(["clash", "pstack"], "heads");
  expect(branch).toEqual({ ref: "clash", dir: "pstack" });
  expect(await commit(branch.ref)).toBe(head);
  const literal = await source.splitTree(["refs", "heads", "clash", "pstack"]);
  expect(literal).toEqual({ ref: "refs/heads/clash", dir: "pstack" });
  expect(await commit(literal.ref)).toBe(tagged);
});

test("no prefix naming a ref leaves the whole remainder as a subtree", async () => {
  expect(await new GitSource(repo).splitTree(["nope", "pstack"])).toEqual({
    dir: "nope/pstack",
  });
});

test("discovery scoped to the split subtree finds the plugin's own skills", async () => {
  const source = new GitSource(repo);
  const { ref, dir } = await source.splitTree(["side", "pstack"]);
  const rev = await source.resolve(ref);
  const skills = await source.discover(rev.commit, dir);
  expect(skills.map((s) => [s.name, s.path])).toEqual([["tdd", "pstack/skills/tdd"]]);
});

const NO_COMMIT = "git source: no commit to read";

test("a read without a commit fails instead of standing in for a revision", async () => {
  const source = new GitSource(repo);
  await expect(source.discover(undefined)).rejects.toThrow(NO_COMMIT);
  await expect(source.fetchFiles(undefined, "pstack/skills/tdd")).rejects.toThrow(NO_COMMIT);
});

test("fetching many files uses a bounded number of git processes and preserves every byte", async () => {
  const source = new GitSource(pathToFileURL(repo).href);
  const rev = await source.resolve("main");
  const fetchWithTrace = async (path: string, traceName: string) => {
    const trace = join(tmp, traceName);
    const restoreEnv = captureEnv("GIT_TRACE2_EVENT");
    process.env.GIT_TRACE2_EVENT = trace;
    try {
      const files = await source.fetchFiles(rev.commit, path);
      return { files, trace };
    } finally {
      restoreEnv();
    }
  };
  const single = await fetchWithTrace("pstack/single", "single-fetch-trace.json");
  const many = await fetchWithTrace("pstack/skills/tdd", "many-fetch-trace.json");

  // ls-tree, cat-file, prefetch, cat-file.
  expect(await skiGitProcesses(single.trace)).toBe(4);
  expect(await skiGitProcesses(many.trace)).toBe(4);
  expect(many.files).toHaveLength(SUPPORTING_FILE_COUNT + 2);
  expect(many.files.some((file) => file.path === "vendor")).toBeFalse();
  expect(many.files.find((file) => file.path === "large.bin")?.content).toEqual(LARGE_FILE);
  expect(integrityOf(many.files)).toBe(await integrityOfDir(join(repo, "pstack", "skills", "tdd")));
});

test("a path that git would quote reads as the name on disk", async () => {
  const source = new GitSource(repo);
  const rev = await source.resolve("main");

  const files = await source.fetchFiles(rev.commit, "pstack/single");

  expect(files.map((file) => file.path)).toEqual(["SKILL.md", "café.txt", 'tab\t"quote".txt']);
  expect(integrityOf(files)).toBe(await integrityOfDir(join(repo, "pstack", "single")));
});

test("a source fetched once in a run is reused by later calls and other instances", async () => {
  const source = new GitSource(repo);
  const rev = await source.resolve("main");
  await source.discover(rev.commit, "pstack");
  await writeFile(join(repo, "pstack", "skills", "tdd", "notes.md"), "later\n");
  await $`git -C ${repo} add -A`.quiet();
  await $`git -C ${repo} -c commit.gpgsign=false -c user.email=t@t -c user.name=t commit -q -m later`.quiet();

  expect((await source.resolve("main")).commit).toBe(rev.commit!);
  expect((await new GitSource(repo).resolve("main")).commit).toBe(rev.commit!);
});

test("a release past the cooldown is found with the same number of git calls, however many tags wait", async () => {
  const DAY = 86_400;
  const NOW = 1_700_000_000;
  const callsWith = async (young: number): Promise<{ calls: number; fetches: number }> => {
    const tagged = join(tmp, `tagged-${young}`);
    await mkdir(tagged, { recursive: true });
    await initRepo(tagged);
    await $`git -C ${tagged} config uploadpack.allowFilter true`.quiet();
    const release = async (body: string, age: number, tag: string): Promise<string> => {
      await writeFile(join(tagged, "SKILL.md"), body);
      const commit = await commitAll(tagged, tag, NOW - age * DAY);
      await tagHead(tagged, tag);
      return commit;
    };
    const commit = await release("one\n", 60, "v1.0.0");
    await release("two\n", 21, "v1.1.0");
    for (let index = 0; index < young; index++) await release(`${index}\n`, 1, `v2.${index}.0`);
    const source = new GitSource(pathToFileURL(tagged).href);
    await source.resolve();
    const trace = join(tmp, `tagged-${young}.json`);
    const restoreEnv = captureEnv("GIT_TRACE2_EVENT");
    process.env.GIT_TRACE2_EVENT = trace;
    try {
      const offered = await source.upstreamPastCooldown(
        {
          name: "tagged",
          source: source.id,
          branch: "main",
          path: "",
          commit,
          integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
          track: "auto",
          tag: "v1.0.0",
        },
        { days: 3, now: NOW },
      );
      expect(offered).toMatchObject({ revision: { tag: "v1.1.0" }, outdated: true });
    } finally {
      restoreEnv();
    }
    const fetches = (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { event?: string; argv?: string[] })
      .filter(({ event, argv }) => event === "start" && argv?.includes("fetch")).length;
    return { calls: await skiGitProcesses(trace), fetches };
  };

  const [one, many] = [await callsWith(1), await callsWith(12)];

  expect(many).toEqual(one);
  // The SKILL.md of the offered release.
  expect(many.fetches).toBeLessThanOrEqual(1);
});

test("upstream counts commits ahead without reading a dash-prefixed commit as an option", async () => {
  const commit = `--output=${join(tmp, "probe")}`;
  const upstream = await new GitSource(repo).upstream({
    name: "tdd",
    source: repo,
    branch: "main",
    path: "pstack/skills/tdd",
    commit,
    integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    track: "auto",
  });
  expect(upstream).toMatchObject({ outdated: true, ahead: 0 });
  expect((await readdir(tmp)).filter((name) => name.startsWith("probe"))).toEqual([]);
});

test("changes compares only the files of the skill, and names what it cannot compare", async () => {
  const work = join(tmp, "excluded");
  const skill = join(work, "demo");
  const write = async (text: string): Promise<string> => {
    await mkdir(join(skill, "node_modules", "lib"), { recursive: true });
    await writeFile(join(skill, "SKILL.md"), `${text}\n`);
    await writeFile(join(skill, "node_modules", "lib", "config"), `config ${text}\n`);
    if (text === "one") await writeFile(join(skill, "gone.md"), "gone\n");
    else await rm(join(skill, "gone.md"));
    await $`git -C ${work} add -A -f`.quiet();
    await $`git -C ${work} -c commit.gpgsign=false -c user.email=t@t -c user.name=t commit -q -m ${text}`.quiet();
    return (await $`git -C ${work} rev-parse HEAD`.text()).trim();
  };
  await mkdir(work);
  await $`git -C ${work} init -q -b main --template=`.quiet();
  const [commit, next] = [await write("one"), await write("two")];
  const source = new GitSource(work);
  const installed = {
    name: "demo",
    source: work,
    path: "demo",
    integrity: "",
    track: "auto",
  } as const;
  const after = await source.fetchFiles(next, "demo");

  const { patch, files } = await source.changes({ ...installed, commit }, after, "");
  expect(files.map(({ path, notes }) => [path, notes])).toEqual([
    ["SKILL.md", []],
    ["gone.md", ["deleted"]],
  ]);
  expect(patch).not.toContain("config");

  const missing = await source.changes({ ...installed, commit: "a".repeat(40) }, after, "");
  expect(missing.stat).toBe("(the recorded commit is missing upstream; showing no diff)");
});
