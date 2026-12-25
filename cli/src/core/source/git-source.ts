import {
  type CloneOptions,
  commitTime,
  defaultBranch,
  ensureClone,
  type FetchProgress,
  findRef,
  git,
  isBlob,
  isBranch,
  isTag,
  lsTreeEntries,
  pathHistory,
  prefetchBlobs,
  readBlobs,
  subtreeOid,
  type TreeEntry,
} from "./git.ts";
import { diffFiles, noDiff } from "./files-diff.ts";
import { MODE_GITLINK, isSkillContent, type SkillFile } from "../skill/files.ts";
import { discoverPaths, discoverSkills, type DiscoveredSkill } from "./discover.ts";
import { repoName, type RefNamespace } from "./coordinate.ts";
import { resolveRevision, resolveUpstream, type Revision } from "./revision.ts";
import type { InstalledSkill } from "../install/destination.ts";
import type { Scope } from "../paths.ts";
import type { Anchored, Changes, PastContent, SkillContent, Upstream, Source } from "./index.ts";

// How many commits that changed a skill path `history` reads back from the newest.
const HISTORY_LIMIT = 100;

const commitOf = (skill: InstalledSkill): string => {
  if (!skill.commit) throw new Error(`${skill.name}: lockfile entry has no commit`);
  return skill.commit;
};
const branchOf = (skill: InstalledSkill): string => {
  if (!skill.branch) throw new Error(`${skill.name}: lockfile entry has no branch`);
  return skill.branch;
};

// A raw GitHub URL names its ref in full, so the ref stays a choice even on the default branch.
const qualifiedRef = async (
  clone: string,
  namespace: RefNamespace,
  name: string,
): Promise<string | null> => {
  if (namespace === "heads") return (await isBranch(clone, name)) ? name : null;
  if (!(await isTag(clone, name))) return null;
  // findRef tries a branch first, so a tag keeps its prefix when a branch has its name.
  return (await isBranch(clone, name)) ? `refs/tags/${name}` : name;
};

const pathInSkill = (entry: TreeEntry, skill: string): string =>
  entry.path.slice(skill ? skill.length + 1 : 0);

const skillEntries = async (clone: string, commit: string, skill: string): Promise<TreeEntry[]> =>
  (await lsTreeEntries(clone, commit, skill)).filter(
    (entry) => entry.mode !== MODE_GITLINK && isSkillContent(pathInSkill(entry, skill)),
  );

const requireCommit = (rev: string | undefined): string => {
  if (!rev) throw new Error("git source: no commit to read");
  return rev;
};

export class GitSource implements Source {
  readonly kind = "git" as const;
  readonly display: string;
  constructor(
    readonly id: string,
    private readonly options: CloneOptions = {},
  ) {
    this.display = id;
  }

  private clone(): Promise<string> {
    return ensureClone(this.id, this.options);
  }

  forScope(_scope: Scope): Anchored {
    return { source: this, root: "" };
  }

  async resolve(userRef?: string): Promise<Revision> {
    return resolveRevision(await this.clone(), this.id, userRef);
  }

  async upstream(skill: InstalledSkill): Promise<Upstream> {
    const clone = await this.clone();
    const commit = commitOf(skill);
    const branch = branchOf(skill);
    const upstream = await resolveUpstream(clone, this.id, branch, skill);
    const baseOid = await subtreeOid(clone, commit, skill.path);
    const headOid = await subtreeOid(clone, upstream.commit, skill.path);
    const manifest = skill.path ? `${skill.path}/SKILL.md` : "SKILL.md";
    const gone = headOid === null || !(await isBlob(clone, upstream.commit, manifest));
    const outdated = !gone && (baseOid === null || baseOid !== headOid);
    const moved = !gone && !outdated && upstream.commit !== commit;
    let ahead = 0;
    if (outdated) {
      const pathspec = skill.path ? ["--", skill.path] : [];
      const counted = await git(
        ["rev-list", "--count", "--end-of-options", `${commit}..${upstream.commit}`, ...pathspec],
        clone,
      );
      ahead = counted.code === 0 ? Number.parseInt(counted.out || "0", 10) : 0;
    }
    const track = skill.track;
    return {
      revision: {
        commit: upstream.commit,
        branch,
        track,
        ...(upstream.tag ? { tag: upstream.tag } : {}),
        ...(track === "pin" && upstream.tag ? { pinnedAs: upstream.tag } : {}),
      },
      outdated,
      moved,
      gone,
      ahead,
      ...(outdated || moved ? { committedAt: await commitTime(clone, upstream.commit) } : {}),
    };
  }

  async committedAt(rev: Revision): Promise<number | undefined> {
    return rev.commit ? commitTime(await this.clone(), rev.commit) : undefined;
  }

  async discover(rev: string | undefined, root = ""): Promise<DiscoveredSkill[]> {
    return discoverSkills(await this.clone(), requireCommit(rev), repoName(this.id), root);
  }

  async skillPaths(rev: string | undefined): Promise<string[]> {
    return discoverPaths(await this.clone(), requireCommit(rev));
  }

  async splitTree(
    segments: string[],
    namespace?: RefNamespace,
  ): Promise<{ ref?: string; dir: string }> {
    const clone = await this.clone();
    // Try the longest ref because branch names can contain slashes.
    for (let refSegmentCount = segments.length; refSegmentCount > 0; refSegmentCount--) {
      const name = segments.slice(0, refSegmentCount).join("/");
      const dir = segments.slice(refSegmentCount).join("/");
      if (namespace !== undefined) {
        const ref = await qualifiedRef(clone, namespace, name);
        if (ref !== null) return { ref, dir };
        continue;
      }
      if (!(await findRef(clone, name))) continue;
      const defaultRef = await defaultBranch(clone).catch(() => null);
      return name === defaultRef ? { dir } : { ref: name, dir };
    }
    return { dir: segments.join("/") };
  }

  async prefetch(contents: SkillContent[], onProgress?: FetchProgress): Promise<void> {
    const clone = await this.clone();
    const entries = await Promise.all(
      contents.map(({ commit, path }) => skillEntries(clone, requireCommit(commit), path)),
    );
    await prefetchBlobs(
      clone,
      entries.flat().map((entry) => entry.oid),
      onProgress,
    );
  }

  async fetchFiles(rev: string | undefined, path: string): Promise<SkillFile[]> {
    const commit = requireCommit(rev);
    const clone = await this.clone();
    const files = await skillEntries(clone, commit, path);
    const contents = await readBlobs(
      clone,
      files.map((entry) => entry.oid),
    );
    return files.map((entry, index) => ({
      path: pathInSkill(entry, path),
      content: contents[index]!,
      mode: entry.mode,
    }));
  }

  // A pinned revision has one content. A followed one also has the branch head and older content.
  async history(rev: Revision, path: string): Promise<PastContent[]> {
    const commit = requireCommit(rev.commit);
    if (rev.track === "pin") return pathHistory(await this.clone(), [commit], path, 0);
    const head = rev.branch ? [`origin/${rev.branch}`] : [];
    return pathHistory(await this.clone(), [commit, ...head], path, HISTORY_LIMIT);
  }

  // Both sides are what niksi installs, so a file it leaves out never shows in the diff.
  async changes(from: InstalledSkill, after: SkillFile[], _installed: string): Promise<Changes> {
    try {
      const before = await this.fetchFiles(commitOf(from), from.path);
      // A skill has at least one file, so none means that a rewritten upstream dropped the commit.
      if (before.length === 0) return noDiff("the recorded commit is missing upstream");
      return await diffFiles(before, after);
    } catch (error) {
      return noDiff((error as Error).message);
    }
  }
}
