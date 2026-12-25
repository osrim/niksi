import { isAbsolute, resolve as resolvePath } from "node:path";
import { userHome } from "../paths.ts";
import { RetypeError, usageError } from "../usage.ts";

export type SourceKind = "git" | "local";

export interface Coordinate {
  repo: string;
  kind: SourceKind;
  skill?: string;
  ref?: string;
  tree?: string[];
  // Set when a raw GitHub URL names its ref in full: tree starts with a branch or a tag name.
  refNamespace?: RefNamespace;
}

export type RefNamespace = "heads" | "tags";

const GITHUB_SHORTHAND = /^[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*$/u;

const HASH_REJECTED =
  "# is not a skill separator.\nPut the skill in the path: owner/repo/tdd@v1.2.0 or ./repo/tdd.";

const LOCAL_PATH = /^(~|\.{1,2})?\//u;

const isLocalPath = (raw: string): boolean =>
  LOCAL_PATH.test(raw) || raw === "~" || raw === "." || raw === "..";

// The user part follows the lockfile's [user@]host:path rule: anything Git hands to SSH except a
// leading -. A bracketed host can hold colons.
const SCP_AUTHORITY = /^[^-@/:\s][^@/:\s]*@(?:\[[^\]]*\]|[^:/[]+):/u;

export const repoName = (repo: string): string =>
  repo
    .replace(SCP_AUTHORITY, "")
    .replace(/\/+$/u, "")
    .split("/")
    .pop()!
    .replace(/\.git$/u, "");

// A local folder can end in .git, and that is its name.
const LOCAL_SOURCE = /^(?:local:|\/)/u;

export const friendlySource = (source: string): string =>
  LOCAL_SOURCE.test(source)
    ? source
    : source
        .replace(/^(https?:\/\/|ssh:\/\/|git@|file:\/\/)/u, "")
        .replace(/^github\.com[:/]/u, "")
        .replace(/\.git$/u, "");

const TREE_MARKERS = new Set(["tree", "blob", "blame", "raw", "src"]);
const REF_MARKERS = new Set(["commit", "commits", "releases", "tags"]);

const URL_AUTHORITY = /^[a-z][a-z\d+.-]*:\/\/[^/]*/iu;
const PATH_REF_SEPARATOR = /(?<!\/)@/gu;
const GIT_REF_SEPARATOR = /\.git@/gu;

const refAfterLastSlash = (input: string): number => {
  const last = input.lastIndexOf("@");
  return last > input.lastIndexOf("/") ? last : -1;
};

const firstMatchFrom = (pattern: RegExp, input: string, from: number): number => {
  pattern.lastIndex = from;
  return pattern.exec(input)?.index ?? -1;
};

const isForgeMarker = (part: string, index: number): boolean =>
  part === "-" ? index > 0 : index >= 2 && (TREE_MARKERS.has(part) || REF_MARKERS.has(part));

// A .git@ past a forge marker such as /tree/ sits in the discovery path, not the repo path.
const repoGitRefSeparator = (input: string, from: number): number => {
  const at = firstMatchFrom(GIT_REF_SEPARATOR, input, from);
  if (at === -1) return -1;
  const segments = input.slice(from, at).split("/").filter(Boolean);
  return segments.some(isForgeMarker) ? -1 : at + ".git".length;
};

// A ref can hold slashes (feature/x). A local or URL path can hold an @ too, so there a ref with
// slashes must follow a repo path that ends in .git, as in pip's git+https://host/repo.git@ref.
const refSeparatorOf = (input: string, scp: boolean): number => {
  if (!scp && isLocalPath(input)) return refAfterLastSlash(input);
  const authority = URL_AUTHORITY.exec(input)?.[0];
  if (authority === undefined) {
    const afterGit = firstMatchFrom(GIT_REF_SEPARATOR, input, 0);
    return afterGit === -1
      ? firstMatchFrom(PATH_REF_SEPARATOR, input, 0)
      : afterGit + ".git".length;
  }
  const afterGit = repoGitRefSeparator(input, authority.length);
  return afterGit === -1 ? refAfterLastSlash(input) : afterGit;
};

const splitRef = (input: string, scp: boolean): { base: string; ref?: string } => {
  const refSeparator = refSeparatorOf(input, scp);
  if (refSeparator > 0) {
    return { base: input.slice(0, refSeparator), ref: input.slice(refSeparator + 1) };
  }
  return { base: input };
};

const splitRefPastAuthority = (input: string): { base: string; ref?: string; scp: boolean } => {
  const authority = SCP_AUTHORITY.exec(input)?.[0] ?? "";
  const scp = authority !== "";
  const { base, ref } = splitRef(input.slice(authority.length), scp);
  return {
    base: base && authority + base,
    ...(ref !== undefined ? { ref } : {}),
    scp,
  };
};

const FILE_MARKERS = new Set(["blob", "blame", "raw"]);
const SRC_KINDS = new Set(["branch", "tag", "commit", "commits"]);

const dropGitSuffix = (name: string): string => name.replace(/\.git$/u, "");

interface WebUrl {
  repo: string;
  ref?: string;
  tree?: string[];
  refNamespace?: RefNamespace;
}

const refNamespaceOf = (segments: string[]): RefNamespace | undefined =>
  segments[0] === "refs" && (segments[1] === "heads" || segments[1] === "tags")
    ? segments[1]
    : undefined;

const decodeSegment = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new Error(`Invalid percent-encoding in URL path segment ${JSON.stringify(segment)}.`);
  }
};

const parseWebUrl = (raw: string): WebUrl | null => {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;

  const host = url.host.replace(/^www\./u, "");
  const parts = url.pathname.split("/").filter(Boolean).map(decodeSegment);

  if (host === "raw.githubusercontent.com") {
    const [owner, repo, ...rest] = parts;
    if (!owner || !repo || rest.length === 0) return null;
    const refNamespace = refNamespaceOf(rest);
    return {
      repo: `https://github.com/${owner}/${dropGitSuffix(repo)}`,
      tree: rest.slice(refNamespace === undefined ? 0 : 2, -1),
      ...(refNamespace === undefined ? {} : { refNamespace }),
    };
  }

  const dash = parts.indexOf("-");
  const markerAt =
    dash > 0
      ? dash + 1
      : parts.findIndex(
          (part, index) => index >= 2 && (TREE_MARKERS.has(part) || REF_MARKERS.has(part)),
        );

  const kind = markerAt > 0 ? parts[markerAt] : undefined;
  if (kind === undefined || !(TREE_MARKERS.has(kind) || REF_MARKERS.has(kind))) return null;

  const repoEnd = dash > 0 ? dash : markerAt;
  if (repoEnd < 2) return null;
  const segments = parts.slice(0, repoEnd);
  segments[segments.length - 1] = dropGitSuffix(segments[segments.length - 1]!);
  const repo = `${url.protocol}//${host}/${segments.join("/")}`;

  let rest = parts.slice(markerAt + 1);

  if (kind === "releases") return rest[0] === "tag" && rest[1] ? { repo, ref: rest[1] } : { repo };
  if (kind === "tags") return rest[0] ? { repo, ref: rest[0] } : { repo };
  if (kind === "commit" || kind === "commits") return rest[0] ? { repo, ref: rest[0] } : { repo };

  if (kind === "src" && rest[0] !== undefined && SRC_KINDS.has(rest[0])) rest = rest.slice(1);
  if (FILE_MARKERS.has(kind)) rest = rest.slice(0, -1);

  return rest.length > 0 ? { repo, tree: rest } : { repo };
};

const CREDENTIALS_ERROR =
  "Remove the credentials from the URL.\nUse SSH or a git credential helper.";
const PASSWORD_ERROR = "Remove the password from the URL.\nUse an SSH key.";
// `user:password@host` without its `https://`.
const PASSWORD_FIRST = /^[^/@:]+:[^/@]+@/u;
const HTTP_USERINFO = /^https?:\/\/[^/?#\\]*@/iu;
const SSH_PASSWORD = /^ssh:\/\/[^/?#\\@]*:[^/?#\\]*@/iu;

// Reads the text, since splitting off a ref or a URL that does not parse can hide the secret.
const assertNoSecret = (raw: string): void => {
  if (PASSWORD_FIRST.test(raw) || HTTP_USERINFO.test(raw)) throw new Error(CREDENTIALS_ERROR);
  if (SSH_PASSWORD.test(raw)) throw new Error(PASSWORD_ERROR);
};

const USE_INSTEAD = "Use owner/repo, a Git URL, or a local path.";

// An address can hold a secret in a place that no rule knows, so an invalid one is not repeated.
const quoted = (raw: string): string => (/:\/\/|:.*@/u.test(raw) ? "" : ` "${raw}"`);

const assertSafeUrl = (raw: string): void => {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    if (raw.includes("://") && !isLocalPath(raw)) throw new Error(`Invalid URL. ${USE_INSTEAD}`);
    return;
  }
  if (url.protocol === "http:") {
    throw new Error(`Plain HTTP is not supported.\nUse https://${url.host}${url.pathname}.`);
  }
  if (url.protocol === "ssh:") {
    if (url.password) throw new Error(PASSWORD_ERROR);
    return;
  }
  if (url.username || url.password) throw new Error(CREDENTIALS_ERROR);
};

const localPath = (raw: string): string => {
  const expanded = raw === "~" || raw.startsWith("~/") ? userHome() + raw.slice(1) : raw;
  return isAbsolute(expanded) ? expanded : resolvePath(expanded);
};

const cloneUrl = (repo: string, ref: string | undefined): Coordinate => ({
  repo,
  kind: "git",
  ...(ref !== undefined ? { ref } : {}),
});

export const parseCoordinate = (raw: string): Coordinate => {
  const input = raw.trim();
  if (!input) throw new Error("empty coordinate");
  if (input.includes("#")) throw usageError(HASH_REJECTED);
  assertNoSecret(input);

  const { base, ref, scp } = splitRefPastAuthority(input);
  if (ref === "") throw new Error(`invalid coordinate${quoted(raw)}: empty ref after @`);
  if (!base) throw new Error(`invalid coordinate${quoted(raw)}: no repo`);
  if (scp) return cloneUrl(base, ref);
  assertSafeUrl(input);

  if (isLocalPath(base)) {
    if (ref !== undefined) {
      throw new Error(
        `Local paths cannot use @ref.\nUse Git instead: nik add file://${localPath(base)}@${ref}`,
      );
    }
    return { repo: localPath(base), kind: "local" };
  }

  const web = /^https?:\/\//u.test(base) ? parseWebUrl(base) : null;
  if (web) {
    const chosen = ref ?? web.ref;
    return {
      repo: web.repo,
      kind: "git",
      ...(chosen !== undefined ? { ref: chosen } : {}),
      ...(web.tree !== undefined ? { tree: web.tree } : {}),
      ...(web.refNamespace !== undefined ? { refNamespace: web.refNamespace } : {}),
    };
  }

  if (GITHUB_SHORTHAND.test(base)) {
    const [owner, repo, ...rest] = base.split("/");
    const skill = rest.join("/");
    return {
      repo: `https://github.com/${owner}/${repo}`,
      kind: "git",
      ...(skill ? { skill } : {}),
      ...(ref !== undefined ? { ref } : {}),
    };
  }

  if (/^(https?:\/\/|ssh:\/\/|file:\/\/)/u.test(base)) {
    return cloneUrl(base, ref);
  }
  throw new Error(`Invalid coordinate${quoted(raw)}. ${USE_INSTEAD}`);
};

const SKILLS_SH =
  /^(?:https?:\/\/)?(?:www\.)?skills\.sh\/([\w-]+)\/([\w.-]+)(?:\/([\w.-]+))?\/?(?:\?.*)?$/u;

// What to type for a source that people copy from elsewhere and that names no repository to fetch.
export const retypeFor = (raw: string): RetypeError | undefined => {
  const input = raw.trim();
  if (/^\w[\w-]*$/u.test(input)) {
    return new RetypeError(`${input} looks like a skill name. Name its repository too:`, {
      repository: "owner/repo",
      skills: [input],
    });
  }
  const [, owner, repo, skill] = SKILLS_SH.exec(input) ?? [];
  if (owner === undefined || repo === undefined) return undefined;
  return new RetypeError(
    `That is a skills.sh page. Name the repository${skill === undefined ? "" : " and the skill"}:`,
    { repository: `${owner}/${repo}`, skills: skill === undefined ? [] : [skill] },
  );
};

export const parseSource = (raw: string, remedy: string): Coordinate => {
  const coordinate = parseCoordinate(raw);
  if (coordinate.skill !== undefined || coordinate.ref !== undefined || coordinate.tree) {
    throw usageError(`${raw} names a skill or ref inside a source.\n${remedy}`);
  }
  return coordinate;
};
