import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { statOf } from "../patch-stat.ts";
import { readPatch } from "../patch.ts";
import { redact } from "../scan/redact.ts";
import type { SkillFile } from "../skill/files.ts";
import { firstReason, git, type GitResult } from "./git.ts";
import type { Changes } from "./index.ts";

const quoted = (path: string): string =>
  `"${path.replaceAll(/["\\]/gu, String.raw`\$&`).replaceAll("\n", String.raw`\n`)}"`;

const commit = (ref: string, files: SkillFile[]): Buffer[] => [
  Buffer.from(`commit refs/niksi/${ref}\ncommitter niksi <niksi> 0 +0000\ndata 0\n`),
  ...files.flatMap(({ path, content, mode }) => [
    Buffer.from(`M ${mode} inline ${quoted(path)}\ndata ${content.length}\n`),
    content,
    Buffer.from("\n"),
  ]),
];

// Git imports up to 100 objects through a second process, which takes longer than the diff.
const IMPORT = ["-c", "fastimport.unpackLimit=1", "fast-import", "--quiet"];

const DIFF = [
  // Git quotes a name that is not plain ASCII, whatever the user's config says.
  "-c",
  "core.quotePath=true",
  "diff",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  // The prefixes override `diff.noprefix` and `diff.mnemonicPrefix`.
  "--src-prefix=a/",
  "--dst-prefix=b/",
  // Overrides a `diff.orderFile` setting, which stops the diff when its file is gone.
  "-O/dev/null",
  "refs/niksi/before",
  "refs/niksi/after",
];

// `git diff --no-index` would name each file by its full path on disk. `fast-import` applies no
// ignore rules, filters, or line-ending settings.
const compare = async (before: SkillFile[], after: SkillFile[]): Promise<GitResult> => {
  const repo = await mkdtemp(join(tmpdir(), "niksi-diff-"));
  // With `safe.bareRepository=explicit`, Git uses a bare repository only when it is named.
  const inRepo = (args: string[], input?: Buffer): Promise<GitResult> =>
    git(["--git-dir=.", ...args], repo, undefined, input);
  try {
    const created = await git(["init", "--quiet", "--bare", "--template=", repo]);
    if (created.code !== 0) return created;
    const stream = Buffer.concat([...commit("before", before), ...commit("after", after)]);
    const imported = await inRepo(IMPORT, stream);
    return imported.code === 0 ? await inRepo(DIFF) : imported;
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
};

// A note in place of the diff that says why there is none.
export const noDiff = (reason: string): Changes => ({
  stat: `(${redact(reason)}; showing no diff)`,
  patch: "",
  files: [],
});

export const diffFiles = async (before: SkillFile[], after: SkillFile[]): Promise<Changes> => {
  const { code, buf, err } = await compare(before, after);
  if (code !== 0) return noDiff(`git diff failed: ${firstReason(err) || `exit code ${code}`}`);
  const patch = buf.toString("utf8");
  const files = readPatch(patch, before, after);
  return { stat: statOf(files), patch, files };
};
