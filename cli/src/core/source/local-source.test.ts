import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Changes } from "./index.ts";
import { LocalSource } from "./local-source.ts";
import { MODE_EXEC, MODE_FILE } from "../skill/files.ts";
import { captureEnv } from "../../test-env.ts";

let tmp: string;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-local-source-test-")));
  await mkdir(join(tmp, "repo", "skills", "demo"), { recursive: true });
  await writeFile(join(tmp, "repo", "skills", "demo", "SKILL.md"), "---\nname: demo\n---\n");
  await writeFile(join(tmp, "repo", "skills", "demo", "run.sh"), "#!/bin/sh\n");
  await chmod(join(tmp, "repo", "skills", "demo", "run.sh"), 0o755);
  await mkdir(join(tmp, "empty"));
  await writeFile(join(tmp, "file.md"), "not a directory\n");
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

test("the id is the local: prefix and the directory unless one is given", () => {
  expect(new LocalSource("/work/skills").id).toBe("local:/work/skills");
  expect(new LocalSource("/work/skills", "local:./skills").id).toBe("local:./skills");
  expect(new LocalSource("/work/skills").display).toBe("/work/skills");
});

test("resolve names a missing directory, a file, and an empty directory", async () => {
  await expect(new LocalSource(join(tmp, "nope")).resolve()).rejects.toThrow(
    `no such directory: ${join(tmp, "nope")}`,
  );
  await expect(new LocalSource(join(tmp, "file.md")).resolve()).rejects.toThrow(
    `not a directory: ${join(tmp, "file.md")}`,
  );
  await expect(new LocalSource(join(tmp, "empty")).resolve()).rejects.toThrow(
    `${join(tmp, "empty")} is empty`,
  );
});

test("fetchFiles reads one skill below the source with its file modes", async () => {
  const files = await new LocalSource(join(tmp, "repo")).fetchFiles(undefined, "skills/demo");

  expect(files.map(({ path, mode }) => ({ path, mode }))).toEqual([
    { path: "SKILL.md", mode: MODE_FILE },
    { path: "run.sh", mode: MODE_EXEC },
  ]);
});

test("fetchFiles names a skill path that is not there", async () => {
  await expect(
    new LocalSource(join(tmp, "repo")).fetchFiles(undefined, "skills/ghost"),
  ).rejects.toThrow(`no such directory: ${join(tmp, "repo", "skills", "ghost")}`);
});

test("a local source anchored at the filesystem root discovers only below the root", async () => {
  const root = join(tmp, "repo", "skills").slice(1);
  const skills = await new LocalSource("/").discover(undefined, root);

  expect(skills.map(({ name, path }) => ({ name, path }))).toEqual([
    { name: "demo", path: `${root}/demo` },
  ]);
});

test("splitTree joins every segment into the skill directory", async () => {
  expect(await new LocalSource(join(tmp, "repo")).splitTree(["skills", "demo"])).toEqual({
    dir: "skills/demo",
  });
});

const demo = {
  name: "demo",
  source: "local:./repo",
  path: "skills/demo",
  integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  track: "auto",
} as const;

test("changes shows no diff when the installed content is missing", async () => {
  const changes = await new LocalSource(join(tmp, "repo")).changes(
    undefined,
    [],
    join(tmp, "missing-store-entry"),
  );

  expect(changes).toEqual({
    stat: "(installed content is missing; showing no diff)",
    patch: "",
    files: [],
  });
});

const changesUnder = async (gitconfig: string): Promise<Changes> => {
  const restoreEnv = captureEnv("GIT_CONFIG_GLOBAL");
  const config = join(tmp, "hostile-gitconfig");
  await writeFile(config, gitconfig);
  const before = join(tmp, "-installed");
  await mkdir(before, { recursive: true });
  await writeFile(join(before, "SKILL.md"), "---\nname: old\n---\n");
  const source = new LocalSource(join(tmp, "repo"));
  try {
    process.env.GIT_CONFIG_GLOBAL = config;
    return await source.changes(undefined, await source.fetchFiles(undefined, demo.path), before);
  } finally {
    restoreEnv();
  }
};

test("changes ignores a user's external diff tool, text converter, order file, color, and prefix settings", async () => {
  const attributes = join(tmp, "hostile-attributes");
  await writeFile(attributes, "*.md diff=conv\n");

  const { patch } = await changesUnder(
    `[diff]\n\texternal = echo EXTERNAL\n\torderFile = ${join(tmp, "missing-order-file")}\n\tnoprefix = true\n\tmnemonicPrefix = true\n[diff "conv"]\n\ttextconv = echo CONVERTED\n[core]\n\tattributesFile = ${attributes}\n[color]\n\tdiff = always\n\tui = always\n`,
  );

  expect(patch).toContain("diff --git a/SKILL.md b/SKILL.md\n");
  expect(patch).toContain("+name: demo");
  expect(patch).not.toContain("EXTERNAL");
  expect(patch).not.toContain("CONVERTED");
  expect(patch).not.toContain("\u001b[");
});

test("changes shows the diff when Git uses only the bare repositories it is told to", async () => {
  const { stat, files } = await changesUnder("[safe]\n\tbareRepository = explicit\n");

  expect(files.map(({ path }) => path)).toEqual(["SKILL.md", "run.sh"]);
  expect(stat).toStartWith(" SKILL.md | 2 +-\n");
  expect(stat).not.toContain(tmpdir());
});
