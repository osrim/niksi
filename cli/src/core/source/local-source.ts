import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { readDirFiles, type SkillFile } from "../skill/files.ts";
import { discoverIn, type DiscoveredSkill } from "./discover.ts";
import { git, PLAIN_DIFF_ARGS, splitDiff } from "./git.ts";
import { integrityOf } from "../skill/integrity.ts";
import type { Revision } from "./revision.ts";
import type { InstalledSkill } from "../install/destination.ts";
import type { Scope } from "../paths.ts";
import {
  localAnchor,
  LOCAL_PREFIX,
  type Anchored,
  type Changes,
  type Upstream,
  type Source,
  type PastContent,
} from "./index.ts";

const NO_REVISION: Revision = { track: "auto" };

export class LocalSource implements Source {
  readonly kind = "local" as const;
  readonly display: string;
  constructor(
    readonly dir: string,
    readonly id = `${LOCAL_PREFIX}${dir}`,
    display = dir,
  ) {
    this.display = display;
  }

  private subtree(path: string): string {
    return path ? join(this.dir, path) : this.dir;
  }

  forScope(scope: Scope): Anchored {
    const anchor = localAnchor(this.dir, scope);
    return { source: new LocalSource(anchor.dir, anchor.id, this.display), root: anchor.root };
  }

  private async requireDir(path = ""): Promise<string> {
    const dir = this.subtree(path);
    const info = await stat(dir).catch(() => null);
    if (!info) throw new Error(`no such directory: ${dir}`);
    if (!info.isDirectory()) throw new Error(`not a directory: ${dir}`);
    return dir;
  }

  async resolve(): Promise<Revision> {
    const files = await readDirFiles(await this.requireDir());
    if (files.length === 0) throw new Error(`${this.dir} is empty`);
    return NO_REVISION;
  }

  committedAt(): Promise<undefined> {
    return Promise.resolve(undefined);
  }

  async upstream(skill: InstalledSkill): Promise<Upstream> {
    const dir = this.subtree(skill.path);
    const info = await stat(dir).catch(() => null);
    if (!info?.isDirectory()) {
      return { revision: NO_REVISION, outdated: false, moved: false, gone: true, ahead: 0 };
    }
    const files = await readDirFiles(dir);
    const gone = !files.some((file) => file.path === "SKILL.md");
    return {
      revision: NO_REVISION,
      outdated: !gone && integrityOf(files) !== skill.integrity,
      moved: false,
      gone,
      ahead: 0,
    };
  }

  async discover(_rev: string | undefined, root = ""): Promise<DiscoveredSkill[]> {
    const files = await readDirFiles(await this.requireDir(root));
    const prefix = root ? `${root}/` : "";
    const contentByPath = new Map(files.map((file) => [prefix + file.path, file.content]));
    return discoverIn(
      [...contentByPath.keys()],
      (paths) => Promise.resolve(paths.map((path) => contentByPath.get(path) ?? Buffer.alloc(0))),
      basename(this.dir),
      root,
    );
  }

  splitTree(segments: string[]): Promise<{ dir: string }> {
    return Promise.resolve({ dir: segments.join("/") });
  }

  async fetchFiles(_rev: string | undefined, path: string): Promise<SkillFile[]> {
    return readDirFiles(await this.requireDir(path));
  }

  history(_rev: Revision, _path: string): Promise<PastContent[]> {
    return Promise.resolve([{}]);
  }

  async changes(from: InstalledSkill, _to: string | undefined, before: string): Promise<Changes> {
    const after = this.subtree(from.path);
    if (!existsSync(before)) {
      return { stat: "(installed content is missing; showing no diff)", patch: "" };
    }
    const diffed = await git(
      [
        "diff",
        "--no-index",
        ...PLAIN_DIFF_ARGS,
        "--src-prefix=installed/",
        "--dst-prefix=current/",
        "--",
        before,
        after,
      ],
      tmpdir(),
    );
    return splitDiff(diffed.code <= 1 ? diffed.buf.toString("utf8") : "");
  }
}
