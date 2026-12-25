import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SkillFile } from "../skill/files.ts";
import { diffSubtree, diffText, git } from "./git.ts";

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

// Two sets of files compared as Git trees. `git diff --no-index` would name each file by its full
// path on disk. `fast-import` applies no ignore rules, filters, or line-ending settings.
export const diffFiles = async (before: SkillFile[], after: SkillFile[]): Promise<string> => {
  const repo = await mkdtemp(join(tmpdir(), "niksi-diff-"));
  try {
    const created = await git(["init", "--quiet", "--bare", "--template=", repo]);
    if (created.code !== 0) return diffText(created);
    const stream = Buffer.concat([...commit("before", before), ...commit("after", after)]);
    const imported = await git(["fast-import", "--quiet"], repo, undefined, stream);
    if (imported.code !== 0) return diffText(imported);
    return await diffSubtree(repo, "refs/niksi/before", "refs/niksi/after", "");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
};
