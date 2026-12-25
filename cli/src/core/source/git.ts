import { rm } from "node:fs/promises";
import { createLimit } from "../limit.ts";
import { cacheSlot, createWorkDir, placeClone } from "./clone-cache.ts";
import { friendlySource } from "./coordinate.ts";

export interface GitResult {
  code: number;
  out: string;
  buf: Buffer;
  err: string;
}

// Leading `NAME=value` words, then the program: a quoted path or one word.
const SSH_PROGRAM = /^\s*(?:[A-Za-z_]\w*=\S*\s+)*(?:'[^']*'|"(?:[^"\\]|\\.)*"|\S+)/u;

// ssh fails instead of asking for a passphrase or a host key. The user's other ssh options still
// apply. ssh keeps the first value of an option, so BatchMode goes before the user's options, and
// `fallback` options go after them.
const sshBatchEnv = (fallback = ""): Record<string, string> => {
  const command = process.env.GIT_SSH_COMMAND || "ssh";
  const program = SSH_PROGRAM.exec(command)?.[0] ?? command;
  return {
    GIT_SSH_COMMAND: `${program} -o BatchMode=yes${command.slice(program.length)}${fallback}`,
  };
};

// In seconds. Without it, ssh waits as long as the system does, often more than a minute.
const RETRY_LIMIT = " -o ConnectTimeout=10";

// Everything that keeps Git and ssh from asking. An empty GIT_ASKPASS also overrides core.askPass. A
// credential helper still answers from what it has stored, and Git Credential Manager opens no window.
const neverAskEnv = (sshFallback = ""): Record<string, string> => ({
  ...sshBatchEnv(sshFallback),
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "",
  SSH_ASKPASS: "",
  SSH_ASKPASS_REQUIRE: "never",
  GCM_INTERACTIVE: "never",
});

// Clones made with `sshBatch`. No git call in them asks, fetches included.
const batchClones = new Set<string>();

const readText = async (
  stream: ReadableStream<Uint8Array>,
  onText?: (text: string) => void,
): Promise<string> => {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of stream) {
    const part = decoder.decode(chunk, { stream: true });
    text += part;
    onText?.(part);
  }
  return text + decoder.decode();
};

// The clones that `ensureClone` opened in this run, and the failed request of each one whose source
// can't be reached any more. Every Git call goes through `git`, so none asks that source again.
const openClones = new Set<string>();
const lostClones = new Map<string, GitResult>();
const ASKS_SOURCE = new Set(["fetch", "ls-remote"]);

const commandOf = (args: string[]): string => {
  let index = 0;
  while (args[index] === "-c") index += 2;
  return args[index] ?? "";
};

// Each process takes several file descriptors, and macOS allows a shell 256 by default.
const oneOfFew = createLimit(8);

export const git = (
  args: string[],
  cwd?: string,
  env?: Record<string, string>,
  input?: string | Buffer,
  onErr?: (text: string) => void,
): Promise<GitResult> =>
  oneOfFew(async () => {
    const lost = cwd === undefined ? undefined : lostClones.get(cwd);
    const asksSource = ASKS_SOURCE.has(commandOf(args));
    if (lost && asksSource) return lost;
    // Git also fetches on its own when it reads an object that the clone lacks.
    const offline = lost ? { GIT_NO_LAZY_FETCH: "1" } : {};
    const result = await runGit(args, cwd, { ...offline, ...env }, input, onErr);
    // Any other command can quote a path of one skill, or fail for the object of one skill.
    const failed = asksSource && result.code !== 0 && isUnreachable(result.err);
    if (failed && cwd !== undefined && openClones.has(cwd)) lostClones.set(cwd, result);
    return result;
  });

const runGit = async (
  args: string[],
  cwd?: string,
  env?: Record<string, string>,
  input?: string | Buffer,
  onErr?: (text: string) => void,
): Promise<GitResult> => {
  const full = cwd ? ["git", "-C", cwd, ...args] : ["git", ...args];
  const batch = cwd !== undefined && batchClones.has(cwd) ? neverAskEnv() : {};
  // Bun.spawn, not Bun.$: the shell's captured promise can stay pending after the child exits
  // (oven-sh/bun#26580).
  const child = Bun.spawn(full, {
    // Git must not wait for credentials in a non-interactive run. niksi reads Git's messages, so
    // they stay in English: `LC_ALL=C` also overrides `LANGUAGE`, and Git passes file names as bytes.
    // A path is a name from a source, never a pattern.
    env: {
      ...process.env,
      LC_ALL: "C",
      GIT_LITERAL_PATHSPECS: "1",
      GIT_TERMINAL_PROMPT: "0",
      ...batch,
      ...env,
    },
    stdin: input === undefined ? "inherit" : new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, messages, code] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    readText(child.stderr, onErr),
    child.exited,
  ]);
  const buf = Buffer.from(stdout);
  // Git ends each progress step with a carriage return, so an error can follow on the same line.
  const err = messages.replace(/[^\r\n]*\r(?!\n)/gu, "");
  return { code, out: buf.toString("utf8").trim(), buf, err };
};

const clones = new Map<string, Promise<string>>();

const AUTH_REMEDY = "Private repos need an ssh key or a git credential helper that can read them.";
const NOT_FOUND_REMEDY = "Check the name. If it is private, sign in to Git first.";
// ssh names the methods it tried after `Permission denied`. A file that can't be opened has the same
// words without them.
const AUTH_FAILURE =
  /Authentication failed|Permission denied(?: \(|, please try again)|Host key verification/u;
// A server hides whether a repository is private or missing: over https it asks for a login, and
// over ssh GitHub and GitLab each have a line of their own.
const NOT_FOUND =
  /terminal prompts disabled|repository .* not found|^ERROR: Repository not found\.|The project you were looking for could not be found/mu;
const isNotFound = (err: string): boolean => !AUTH_FAILURE.test(err) && NOT_FOUND.test(err);
// Git's hints and warnings, and ssh's `Warning:` and `** WARNING` banners.
const NOTE_LINE = /^(?:hint:|warning:|\*\* )/iu;
// A line with nothing after its prefix, or only a ruler, as in GitLab's ssh banners. Blank lines
// stay, since they separate paragraphs.
const isFiller = (line: string): boolean =>
  line.trim() !== "" && !/[\p{L}\p{N}]/u.test(line.replace(/^(?:remote|fatal|error):/u, ""));
// Git's generic line after ssh or the server explains the failure on the line before.
const REMOTE_UNREADABLE = "fatal: Could not read from remote repository.";

const failureLine = (lines: string[]): string | undefined => {
  const fatal = lines.findIndex((line) => line.startsWith("fatal:"));
  if (fatal === -1) return lines.find((line) => line.startsWith("error:"));
  const before = lines[fatal - 1];
  return lines[fatal] === REMOTE_UNREADABLE && before?.trim() ? before : lines[fatal];
};

// Failures with a plain-words reason, matched on the line `firstReason` picks.
const KNOWN_FAILURES: [RegExp, string][] = [
  [
    /does not appear to be a git repository|^repository '.*' does not exist$/u,
    "not a Git repository",
  ],
  // curl and ssh (`hostname`), then git:// sources.
  [/Could not resolve host|^unable to look up /u, "host not found"],
  // curl, ssh, then git:// sources. Refused and timed out alike.
  [
    /Failed to connect to|Connection timed out after|^ssh: connect to host |^unable to connect to /u,
    "connection failed",
  ],
];

// Git ends many failures with a generic advisory paragraph, so its last line explains nothing.
export const firstReason = (err: string): string => {
  const all = err
    .trim()
    .split(/\r?\n/u)
    .filter((line) => !isFiller(line));
  const lines = all.filter((line) => !NOTE_LINE.test(line));
  const failure = failureLine(lines);
  if (failure) return failure.replace(/^(?:fatal|error):\s*/u, "");
  const paragraph = lines
    .join("\n")
    .split(/\n\s*\n/u)
    .find((p) => p.trim());
  return paragraph?.trim().split("\n").join(" ") ?? all.find((line) => line.trim())?.trim() ?? "";
};

// The whole source is out of reach, so another request to it in this run would fail too.
export class UnreachableError extends Error {}

const isUnreachable = (err: string): boolean =>
  AUTH_FAILURE.test(err) ||
  NOT_FOUND.test(err) ||
  KNOWN_FAILURES.some(([pattern]) => pattern.test(firstReason(err)));

export const gitReason = (result: Pick<GitResult, "err">): string => {
  const reason = firstReason(result.err);
  if (!reason) return "";
  if (AUTH_FAILURE.test(result.err)) return ` (authentication failed)\n${AUTH_REMEDY}`;
  if (isNotFound(result.err)) return ` (repository not found)\n${NOT_FOUND_REMEDY}`;
  const known = KNOWN_FAILURES.find(([pattern]) => pattern.test(reason));
  return ` (${known?.[1] ?? reason})`;
};

const cloneFailure = (repo: string, { err }: GitResult): string =>
  isNotFound(err)
    ? `${friendlySource(repo)} not found.\n${NOT_FOUND_REMEDY}`
    : `cannot reach ${repo}${gitReason({ err })}`;

export interface CloneOptions {
  // ssh and Git fail instead of asking for a login. For a source read from a file on disk, or a run that never asks.
  sshBatch?: boolean;
}

// A failure stays for the run too, so a source that can't be reached is asked once.
export const ensureClone = (repo: string, options: CloneOptions = {}): Promise<string> => {
  let clone = clones.get(repo);
  if (!clone) {
    clone = cloneOrFetch(repo, options).then((path) => {
      openClones.add(path);
      return path;
    });
    clones.set(repo, clone);
  }
  return clone;
};

export const sshAlternate = (repo: string): string | null => {
  if (!repo.startsWith("https://") && !repo.startsWith("http://")) return null;
  let url: URL;
  try {
    url = new URL(repo);
  } catch {
    return null;
  }
  if (url.username || url.password || url.port) return null;
  const path = url.pathname.replace(/^\/+|\/+$/gu, "");
  return path ? `git@${url.hostname}:${path}` : null;
};

const cloneTo = async (repo: string, dest: string, sshBatch: boolean): Promise<GitResult> => {
  const args = ["clone", "--quiet", "--filter=blob:none", "--no-checkout"];
  const httpsAttempt = await git(
    [...args, "--", repo, dest],
    undefined,
    sshBatch ? neverAskEnv() : {},
  );
  const sshRepo = httpsAttempt.code === 0 ? null : sshAlternate(repo);
  if (!sshRepo) return httpsAttempt;
  await rm(dest, { recursive: true, force: true });
  // Nobody asked for the SSH retry, so it never asks. Git's url.<base>.insteadOf can turn its address
  // back into an HTTPS one.
  const sshAttempt = await git([...args, "--", sshRepo, dest], undefined, neverAskEnv(RETRY_LIMIT));
  return sshAttempt.code === 0 ? sshAttempt : httpsAttempt;
};

// Git exits 1 when a ref moved or was locked while it fetched, as another run's fetch does, and 128
// when it cannot read the remote or the clone.
const REFS_REFUSED = 1;
const FETCH_ATTEMPTS = 3;

const fetchClone = async (clone: string): Promise<number> => {
  let code = REFS_REFUSED;
  for (let attempt = 0; attempt < FETCH_ATTEMPTS && code === REFS_REFUSED; attempt++) {
    ({ code } = await git(
      [
        // Without it, a damaged clone makes Git fetch into a repository in a parent directory.
        "--git-dir=.git",
        "-c",
        "remote.origin.followRemoteHEAD=always",
        "fetch",
        "--quiet",
        "--prune",
        "--tags",
        "--force",
        "origin",
      ],
      clone,
    ));
  }
  return code;
};

export const cloneOrFetch = async (repo: string, options: CloneOptions = {}): Promise<string> => {
  const sshBatch = options.sshBatch === true;
  const { current, next } = await cacheSlot(repo);
  let fetched: number | undefined;
  if (current !== undefined) {
    if (sshBatch) batchClones.add(current);
    fetched = await fetchClone(current);
    if (fetched === 0) return current;
  }
  const work = await createWorkDir(repo);
  try {
    const cloned = await cloneTo(repo, work, sshBatch);
    if (cloned.code !== 0) throw new UnreachableError(cloneFailure(repo, cloned));
    // The network can fail for a moment, which leaves the cached clone as good as it was.
    if (current !== undefined && fetched !== REFS_REFUSED && (await fetchClone(current)) === 0) {
      return current;
    }
    if (await placeClone(work, next)) {
      if (sshBatch) batchClones.add(next);
      return next;
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  // The other run's clone can predate this run, so fetch into it.
  return cloneOrFetch(repo, options);
};

export const headCommit = async (clone: string, branch: string): Promise<string> => {
  const result = await git(["rev-parse", `origin/${branch}`], clone);
  if (result.code !== 0) throw new Error(`branch ${branch} not found upstream`);
  return result.out;
};

// false also when Git can't tell, as for a commit that upstream no longer has.
export const isAncestor = async (
  clone: string,
  ancestor: string,
  descendant: string,
): Promise<boolean> =>
  (await git(["merge-base", "--is-ancestor", ancestor, descendant], clone)).code === 0;

export const commitTime = async (clone: string, commit: string): Promise<number> => {
  // log.showSignature in the user's config prints the signature check before the date.
  const result = await git(
    ["log", "-1", "--no-show-signature", "--format=%ct", "--end-of-options", commit, "--"],
    clone,
  );
  const seconds = Number.parseInt(result.out, 10);
  if (result.code !== 0 || Number.isNaN(seconds)) {
    throw new Error(`cannot read the date of ${commit.slice(0, 8)}`);
  }
  return seconds;
};

export const subtreeOid = async (
  clone: string,
  rev: string,
  path: string,
): Promise<string | null> => {
  // Without --verify, rev-parse prints --end-of-options back.
  const result = await git(
    ["rev-parse", "--verify", "--quiet", "--end-of-options", `${rev}:${path}`],
    clone,
  );
  return result.code === 0 ? result.out : null;
};

// A file or symlink, as discovery reads it: a tree or a submodule at `path` is no manifest.
export const isBlob = async (clone: string, rev: string, path: string): Promise<boolean> => {
  // `cat-file -t` downloads a blob that the clone lacks. The tree names the type without it.
  const result = await git(["ls-tree", "--end-of-options", rev, "--", path], clone);
  return result.code === 0 && /^\d+ blob /u.test(result.out);
};

export const hasTree = async (clone: string, commit: string): Promise<boolean> =>
  (
    await git(["cat-file", "-e", "--end-of-options", `${commit}^{tree}`], clone, {
      GIT_NO_LAZY_FETCH: "1",
    })
  ).code === 0;

export interface PathContent {
  commit: string;
  tree: string;
}

// One commit per distinct content of `path`, newest first. The first start comes first, then
// the commits reachable from any start that changed the path, up to `limit` of them.
export const pathHistory = async (
  clone: string,
  starts: string[],
  path: string,
  limit: number,
): Promise<PathContent[]> => {
  const pathspec = path ? ["--", path] : [];
  const listed = await git(
    ["rev-list", `--max-count=${limit}`, "--end-of-options", ...starts, ...pathspec],
    clone,
  );
  if (listed.code !== 0) throw new Error(`cannot read the history of ${path}${gitReason(listed)}`);
  const commits = [starts[0]!, ...listed.out.split("\n").filter(Boolean)];
  const checked = await git(
    ["cat-file", "--batch-check"],
    clone,
    { GIT_NO_LAZY_FETCH: "1" },
    `${commits.map((commit) => `${commit}:${path}`).join("\n")}\n`,
  );
  if (checked.code !== 0)
    throw new Error(`cannot read the history of ${path}${gitReason(checked)}`);
  const seen = new Set<string>();
  const history: PathContent[] = [];
  checked.out.split("\n").forEach((line, index) => {
    const [tree, type] = line.split(" ");
    if (type !== "tree" || seen.has(tree!)) return;
    seen.add(tree!);
    history.push({ commit: commits[index]!, tree: tree! });
  });
  return history;
};

export interface TreeEntry {
  mode: string;
  oid: string;
  path: string;
  // Set when the name is not UTF-8. `path` then only shows about where the file is.
  invalid?: true;
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// Lossy decoding maps distinct invalid bytes to U+FFFD, so two Git paths could name one file.
const decodePath = (bytes: Buffer): Pick<TreeEntry, "path" | "invalid"> => {
  try {
    return { path: utf8.decode(bytes) };
  } catch {
    return { path: bytes.toString("utf8"), invalid: true };
  }
};

export const invalidPathError = (rev: string): Error =>
  new Error(`a path at ${rev} is not valid UTF-8`);

export const lsTreeEntries = async (
  clone: string,
  rev: string,
  ...paths: string[]
): Promise<TreeEntry[]> => {
  const pathspec = paths.length === 0 || paths.includes("") ? [] : ["--", ...paths];
  // Without -z, git C-quotes a path with a tab, a quote, a newline, or a non-ASCII byte.
  const args = ["ls-tree", "-r", "-z", "--end-of-options", rev, ...pathspec];
  const result = await git(args, clone);
  if (result.code !== 0) return [];
  const entries: TreeEntry[] = [];
  let start = 0;
  for (let end; (end = result.buf.indexOf(0, start)) >= 0; start = end + 1) {
    const tab = result.buf.indexOf("\t", start);
    const [mode, , oid] = result.buf.toString("latin1", start, tab).split(" ");
    entries.push({ mode: mode!, oid: oid!, ...decodePath(result.buf.subarray(tab + 1, end)) });
  }
  return entries;
};

export interface TagRef {
  name: string;
  commit: string;
}

export const listTags = async (clone: string): Promise<TagRef[]> => {
  // %(*objectname) resolves annotated tags to their commits.
  const result = await git(
    ["for-each-ref", "refs/tags", "--format=%(refname:short)%09%(objectname)%09%(*objectname)"],
    clone,
  );
  if (result.code !== 0) return [];
  return result.out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name, tagObject, commit] = line.split("\t");
      return { name: name!, commit: commit || tagObject! };
    });
};

export const findRef = async (clone: string, ref: string): Promise<string | null> => {
  for (const candidate of [`origin/${ref}`, `refs/tags/${ref}^{commit}`, `${ref}^{commit}`]) {
    const result = await git(
      ["rev-parse", "--verify", "--quiet", "--end-of-options", candidate],
      clone,
    );
    if (result.code === 0) return result.out;
  }
  return null;
};

export const isBranch = async (clone: string, ref: string): Promise<boolean> => {
  const result = await git(
    ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${ref}`],
    clone,
  );
  return result.code === 0;
};

export const isTag = async (clone: string, ref: string): Promise<boolean> => {
  const result = await git(
    ["rev-parse", "--verify", "--quiet", "--end-of-options", `refs/tags/${ref}^{commit}`],
    clone,
  );
  return result.code === 0;
};

// Git before 2.48 ignores followRemoteHEAD, so a fetch there leaves origin/HEAD on a branch that
// upstream renamed and the fetch pruned.
export const defaultBranch = async (clone: string): Promise<string> => {
  const head = await git(["symbolic-ref", "refs/remotes/origin/HEAD"], clone);
  const recorded = head.out.replace("refs/remotes/origin/", "");
  if (head.code === 0 && (await isBranch(clone, recorded))) return recorded;
  const remote = await git(["ls-remote", "--symref", "origin", "HEAD"], clone);
  const name = /^ref: refs\/heads\/(\S+)\tHEAD$/mu.exec(remote.out)?.[1];
  if (name === undefined) throw new Error("cannot determine the default branch");
  await git(["remote", "set-head", "origin", name], clone);
  return name;
};

const parseBatchBlobs = (result: GitResult, oids: string[]): Array<Buffer | undefined> => {
  if (result.code !== 0) throw new Error(`cannot read blobs${gitReason(result)}`);

  const blobs: Array<Buffer | undefined> = [];
  let offset = 0;
  for (const oid of oids) {
    const headerEnd = result.buf.indexOf("\n", offset);
    if (headerEnd < 0) throw new Error(`cannot read ${oid} (invalid batch response)`);
    const header = result.buf.subarray(offset, headerEnd).toString("utf8");
    if (header === `${oid} missing`) {
      blobs.push(undefined);
      offset = headerEnd + 1;
      continue;
    }
    const sizeText = /^\S+ blob (\d+)$/u.exec(header)?.[1];
    const size = sizeText === undefined ? Number.NaN : Number.parseInt(sizeText, 10);
    const contentStart = headerEnd + 1;
    const contentEnd = contentStart + size;
    if (!Number.isSafeInteger(size) || result.buf[contentEnd] !== 0x0a) {
      throw new Error(`cannot read ${oid} (${header || "invalid batch response"})`);
    }
    blobs.push(result.buf.subarray(contentStart, contentEnd));
    offset = contentEnd + 1;
  }
  return blobs;
};

const oidLines = (oids: string[]): string => `${oids.join("\n")}\n`;

// The blobs that the clone holds, by object id. The others are left out.
export const storedBlobs = async (clone: string, oids: string[]): Promise<Map<string, Buffer>> => {
  const wanted = [...new Set(oids)];
  if (wanted.length === 0) return new Map();
  const blobs = parseBatchBlobs(
    // Without this, cat-file fetches each absent blob on its own.
    await git(["cat-file", "--batch"], clone, { GIT_NO_LAZY_FETCH: "1" }, oidLines(wanted)),
    wanted,
  );
  return new Map(
    wanted.flatMap((oid, index): [string, Buffer][] => {
      const blob = blobs[index];
      return blob === undefined ? [] : [[oid, blob]];
    }),
  );
};

// Git's own lazy-fetch command, verbatim. The filter bounds traversal; the oids on stdin still
// arrive.
const BLOB_FETCH = [
  "-c",
  "fetch.negotiationAlgorithm=noop",
  "fetch",
  "origin",
  "--no-tags",
  "--no-write-fetch-head",
  "--recurse-submodules=no",
  "--filter=blob:none",
  "--stdin",
];

export type FetchProgress = (done: number, total: number) => void;

// Reads `Receiving objects: 40% (2/5)`. The server's own counts start with `remote:`.
const progressReader = (total: number, onProgress: FetchProgress): ((text: string) => void) => {
  let unfinished = "";
  return (text) => {
    const lines = (unfinished + text).split(/[\r\n]/u);
    unfinished = lines.pop() ?? "";
    for (const line of lines) {
      const [, done, of] = /^(?!remote:).*\((\d+)\/(\d+)\)/u.exec(line) ?? [];
      if (Number(of) === total) onProgress(Number(done), total);
    }
  };
};

const fetchBlobs = async (
  clone: string,
  oids: string[],
  onProgress?: FetchProgress,
): Promise<void> => {
  const fetched = await git(
    onProgress ? [...BLOB_FETCH, "--progress"] : BLOB_FETCH,
    clone,
    undefined,
    oidLines(oids),
    onProgress && progressReader(oids.length, onProgress),
  );
  if (fetched.code === 0) return;
  const message = `cannot fetch blobs${gitReason(fetched)}`;
  throw isUnreachable(fetched.err) ? new UnreachableError(message) : new Error(message);
};

// Fetches the blobs that the clone lacks in one request.
export const readBlobs = async (
  clone: string,
  oids: string[],
  onProgress?: FetchProgress,
): Promise<Buffer[]> => {
  const blobs = await storedBlobs(clone, oids);
  const absent = [...new Set(oids)].filter((oid) => !blobs.has(oid));
  if (absent.length > 0) {
    await fetchBlobs(clone, absent, onProgress);
    for (const [oid, blob] of await storedBlobs(clone, absent)) blobs.set(oid, blob);
  }
  return oids.map((oid) => {
    const blob = blobs.get(oid);
    if (blob === undefined) throw new Error(`cannot read ${oid} (missing)`);
    return blob;
  });
};
