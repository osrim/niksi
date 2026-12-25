import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { readDirFiles, type SkillFile } from "../skill/files.ts";
import { discoverIn, type DiscoveredSkill } from "./discover.ts";
import { diffFiles, noDiff } from "./files-diff.ts";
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
  type SkillContent,
  type SkillRead,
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

  async readSkills(contents: SkillContent[]): Promise<SkillRead[]> {
    const read: SkillRead[] = [];
    for (const { commit, path } of contents) {
      read.push(await this.fetchFiles(commit, path).catch((error: Error) => error));
    }
    return read;
  }

  async fetchFiles(_rev: string | undefined, path: string): Promise<SkillFile[]> {
    return readDirFiles(await this.requireDir(path));
  }

  history(_rev: Revision, _path: string): Promise<PastContent[]> {
    return Promise.resolve([{}]);
  }

  async changes(
    _before: SkillRead | undefined,
    after: SkillFile[],
    installed: string,
  ): Promise<Changes> {
    if (!existsSync(installed)) return noDiff("installed content is missing");
    return diffFiles(await readDirFiles(installed), after);
  }
}
