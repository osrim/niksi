import { realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { projectRoot, userHome, type Scope } from "../paths.ts";
import type { DiscoveredSkill } from "./discover.ts";
import type { SourceKind, Coordinate, RefNamespace } from "./coordinate.ts";
import type { Revision } from "./revision.ts";
import type { SkillFile } from "../skill/files.ts";
import type { InstalledSkill } from "../install/destination.ts";
import { GitSource } from "./git-source.ts";
import type { CloneOptions } from "./git.ts";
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
  stat: string;
  patch: string;
}

// One distinct content of a skill path. A local source has one: its current files.
export interface PastContent {
  commit?: string;
  tree?: string;
}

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
  fetchFiles(rev: string | undefined, path: string): Promise<SkillFile[]>;
  history(rev: Revision, path: string): Promise<PastContent[]>;
  changes(from: InstalledSkill, to: string | undefined, before: string): Promise<Changes>;
}

export const sourceFor = (id: string, base?: string, clone?: CloneOptions): Source => {
  if (id.startsWith(LOCAL_PREFIX)) {
    const dir = id.slice(LOCAL_PREFIX.length);
    return new LocalSource(isAbsolute(dir) ? dir : resolve(base ?? projectRoot(), dir));
  }
  return new GitSource(id, clone);
};

export const sourceForCoordinate = (coordinate: Coordinate): Source =>
  coordinate.kind === "local" ? new LocalSource(coordinate.repo) : new GitSource(coordinate.repo);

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

const sameDir = (a: string, b: string): boolean => realOrGiven(a) === realOrGiven(b);

// Nobody means `/` as one source, and a home directory only when a skill was recorded from it. A
// path to a source shrinks to one of them when a shell variable in it is empty.
export const coversHome = (
  { kind, repo }: Coordinate,
  recorded: { source: string; root?: string | undefined }[],
): boolean => {
  if (kind !== "local" || !within(repo, userHome())) return false;
  if (within(repo, "/")) return true;
  const isRecorded = recorded.some(
    ({ source, root = "" }) =>
      source.startsWith(LOCAL_PREFIX) && sameDir(join(coordinateFor(source), root), repo),
  );
  return !isRecorded && (sameDir(repo, userHome()) || !insideProject(repo));
};
