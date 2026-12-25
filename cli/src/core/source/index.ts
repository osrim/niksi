import { realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { projectRoot, type Scope } from "../paths.ts";
import type { DiscoveredSkill } from "./discover.ts";
import type { SourceKind, Coordinate, RefNamespace } from "./coordinate.ts";
import type { Revision } from "./revision.ts";
import type { FilePatch } from "../patch.ts";
import type { SkillFile } from "../skill/files.ts";
import type { InstalledSkill } from "../install/destination.ts";
import { GitSource } from "./git-source.ts";
import type { CloneOptions, FetchProgress } from "./git.ts";
import { LocalSource } from "./local-source.ts";

export const LOCAL_PREFIX = "local:";

export interface Upstream {
  revision: Revision;
  outdated: boolean;
  moved: boolean;
  gone: boolean;
  ahead: number;
  committedAt?: number;
}

export interface Changes {
  // The changed line counts, or a note that says why there is no diff. Secrets are masked.
  stat: string;
  // What Git prints, with nothing masked, for a person who reads the files in a pager.
  patch: string;
  // The same changes with secrets masked, for the screen and the report.
  files: FilePatch[];
}

// One distinct content of a skill path. A local source has one: its current files.
export interface PastContent {
  commit?: string;
  tree?: string;
}

export interface SkillContent {
  commit?: string | undefined;
  path: string;
}

// The files of one skill, or why they can't be read. A commit or a path that is gone has no files.
export type SkillRead = SkillFile[] | Error;

export interface Anchored {
  source: Source;
  root: string;
}

export interface Source {
  readonly kind: SourceKind;
  readonly display: string;
  readonly id: string;

  forScope(scope: Scope): Anchored;
  resolve(userRef?: string): Promise<Revision>;
  upstream(skill: InstalledSkill): Promise<Upstream>;
  committedAt(rev: Revision): Promise<number | undefined>;
  discover(rev: string | undefined, root?: string): Promise<DiscoveredSkill[]>;
  splitTree(segments: string[], namespace?: RefNamespace): Promise<{ ref?: string; dir: string }>;
  // Reads many skills with one request, in the order asked. One broken skill fails only itself.
  readSkills(contents: SkillContent[], onProgress?: FetchProgress): Promise<SkillRead[]>;
  fetchFiles(rev: string | undefined, path: string): Promise<SkillFile[]>;
  history(rev: Revision, path: string): Promise<PastContent[]>;
  // What `after` changes. A Git source compares it with the files of the recorded commit, `before`,
  // and a local source with the directory of the installed copy.
  changes(before: SkillRead | undefined, after: SkillFile[], installed: string): Promise<Changes>;
}

export const sourceFor = (id: string, base?: string, clone?: CloneOptions): Source => {
  if (id.startsWith(LOCAL_PREFIX)) {
    const dir = id.slice(LOCAL_PREFIX.length);
    return new LocalSource(isAbsolute(dir) ? dir : resolve(base ?? projectRoot(), dir));
  }
  return new GitSource(id, clone);
};

export const sourceForCoordinate = (coordinate: Coordinate, clone?: CloneOptions): Source =>
  coordinate.kind === "local"
    ? new LocalSource(coordinate.repo)
    : new GitSource(coordinate.repo, clone);

const realOrGiven = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const within = (parent: string, child: string): boolean => {
  const rel = relative(realOrGiven(parent), realOrGiven(child));
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
};

export const insideProject = (dir: string): boolean => within(projectRoot(), dir);

export const localAnchor = (
  dir: string,
  scope: Scope,
): { dir: string; id: string; root: string } => {
  const anchor = scope === "project" && insideProject(dir) ? realOrGiven(projectRoot()) : "/";
  return {
    dir: anchor,
    id: `${LOCAL_PREFIX}${anchor === "/" ? "/" : "."}`,
    root: relative(anchor, realOrGiven(dir)),
  };
};

export const coordinateFor = (sourceId: string): string =>
  sourceId.startsWith(LOCAL_PREFIX)
    ? resolve(projectRoot(), sourceId.slice(LOCAL_PREFIX.length))
    : sourceId;

export type DiscoveryLocation = Pick<
  InstalledSkill,
  "source" | "branch" | "root" | "pinnedAs" | "tag" | "commit"
>;

export const discoveryCoordinate = (skill: DiscoveryLocation): string | undefined => {
  const coordinate = coordinateFor(skill.source);
  if (!skill.root) return coordinate;
  if (skill.source.startsWith(LOCAL_PREFIX)) return join(coordinate, skill.root);
  if (!coordinate.startsWith("https://")) return undefined;
  // A followed entry records its latest tag too, and a tree URL at a tag would pin the dependency.
  const ref = skill.pinnedAs || skill.branch || skill.tag || skill.commit;
  if (!ref) return undefined;
  const segments = [...ref.split("/"), ...skill.root.split("/")];
  return `${coordinate}/tree/${segments.map(encodeURIComponent).join("/")}`;
};

interface Located {
  source: string;
  path: string;
}

const isLocal = (skill: Located): boolean => skill.source.startsWith(LOCAL_PREFIX);

const localDir = (skill: Located): string =>
  realOrGiven(join(coordinateFor(skill.source), skill.path));

export const sameSkill = (a: Located, b: Located): boolean =>
  isLocal(a) && isLocal(b)
    ? localDir(a) === localDir(b)
    : a.source === b.source && a.path === b.path;

export const sourceMatches = (skill: Located, coordinate: Coordinate): boolean =>
  coordinate.kind === "local"
    ? isLocal(skill) && within(coordinate.repo, localDir(skill))
    : skill.source === coordinate.repo;
