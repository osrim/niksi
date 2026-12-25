import type { TagRef } from "./git.ts";

interface SemVer {
  version: string;
  prerelease: boolean;
}

const SEMVER_TAG = /^[vV]?(\d+\.\d+)(?:\.(\d+))?([-+].*)?$/u;

export const parseSemver = (input: string): SemVer | null => {
  const match = input.match(SEMVER_TAG);
  if (!match) return null;
  return {
    version: `${match[1]}.${match[2] ?? 0}${match[3] ?? ""}`,
    prerelease: match[3]?.startsWith("-") ?? false,
  };
};

interface Release {
  tag: TagRef;
  version: string;
}

const versionOf = (name: string, prefixes: string[]): SemVer | null => {
  const prefix = prefixes.find((candidate) => name.startsWith(candidate));
  return prefix === undefined ? null : parseSemver(name.slice(prefix.length));
};

const newestFirst = (tags: TagRef[], prefixes: string[]): Release[] =>
  tags
    .flatMap((tag) => {
      const version = versionOf(tag.name, prefixes);
      return version && !version.prerelease ? [{ tag, version: version.version }] : [];
    })
    .toSorted((a, b) => Bun.semver.order(b.version, a.version));

const scopedPrefixes = (repoName: string): string[] => [`${repoName}@`, `${repoName}-v`];

const stableReleases = (tags: TagRef[], repoName: string): Release[] => {
  const scoped = newestFirst(tags, scopedPrefixes(repoName));
  return scoped.length > 0 ? scoped : newestFirst(tags, [""]);
};

export const isNewerVersion = (candidate: string, current: string): boolean => {
  const parsedCandidate = parseSemver(candidate);
  const parsedCurrent = parseSemver(current);
  return Boolean(
    parsedCandidate &&
    parsedCurrent &&
    !parsedCandidate.prerelease &&
    Bun.semver.order(parsedCandidate.version, parsedCurrent.version) > 0,
  );
};

export const pickLatestTag = (tags: TagRef[], repoName: string): TagRef | null =>
  stableReleases(tags, repoName)[0]?.tag ?? null;

// The stable tags with a higher version than the installed tag, newest first. An installed tag
// without a version compares with nothing, so no tag counts as newer.
export const newerTags = (
  tags: TagRef[],
  repoName: string,
  installed: string | undefined,
): TagRef[] => {
  const releases = stableReleases(tags, repoName);
  if (installed === undefined) return releases.map(({ tag }) => tag);
  const current = versionOf(installed, [...scopedPrefixes(repoName), ""]);
  if (!current) return [];
  return releases
    .filter(({ version }) => Bun.semver.order(version, current.version) > 0)
    .map(({ tag }) => tag);
};
