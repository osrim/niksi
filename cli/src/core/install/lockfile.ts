import { readFile, mkdir } from "node:fs/promises";
import { dirname, posix, win32 } from "node:path";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";
import { AGENT_IDS, type AgentId } from "./agents.ts";
import { lockPath, type Scope } from "../paths.ts";
import { pathCopyTarget } from "./path-copy.ts";
import { sameSkill } from "../source/index.ts";
import { COMMIT_HASH } from "../source/revision.ts";

export interface LockEntry {
  source: string;
  branch?: string;
  path: string;
  root?: string;
  commit?: string;
  integrity: string;
  track: "auto" | "pin";
  pinnedAs?: string;
  tag?: string;
  copy?: true;
  agents?: AgentId[];
  copyPath?: string;
  review?: Review;
  disabled?: true;
}

export interface ExternalVerdict {
  tool: string;
  version: string;
  result: string;
  findings: number;
}

export interface Review {
  acceptedRules?: string[];
  external?: ExternalVerdict;
}

export interface Lockfile {
  lockfileVersion: 2;
  skills: Record<string, LockEntry>;
}

export interface LoadedLockfile {
  scope: Scope;
  file: string;
  lock: Lockfile;
  exists: boolean;
}

export type Placement =
  | { kind: "link"; agents: AgentId[] }
  | { kind: "agent-copy"; agents: AgentId[] }
  | { kind: "path-copy"; copyPath: string };

export const placementOf = (entry: LockEntry): Placement => {
  if (entry.copyPath !== undefined) return { kind: "path-copy", copyPath: entry.copyPath };
  if (entry.copy) return { kind: "agent-copy", agents: entry.agents ?? [] };
  return { kind: "link", agents: entry.agents ?? [] };
};

// A link entry from a version 1 lockfile records no agents until a write names them.
export const recordLinkAgents = (entry: LockEntry, agents: AgentId[]): void => {
  if (placementOf(entry).kind === "link" && entry.agents === undefined && agents.length > 0) {
    entry.agents = AGENT_IDS.filter((agent) => agents.includes(agent));
  }
};

// Skill names such as `__proto__` and `constructor` are valid, so tables keyed by them have no prototype.
export const skillTable = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;

export const emptyLock = (): Lockfile => ({ lockfileVersion: 2, skills: skillTable() });

export const splitDisabled = (lock: Lockfile): { enabled: Lockfile; disabled: Lockfile } => {
  const enabled = emptyLock();
  const disabled = emptyLock();
  for (const [name, entry] of Object.entries(lock.skills)) {
    (entry.disabled ? disabled : enabled).skills[name] = entry;
  }
  return { enabled, disabled };
};

export const filterLock = (lock: Lockfile, keep: (entry: LockEntry) => boolean): Lockfile => {
  const kept = emptyLock();
  for (const [name, entry] of Object.entries(lock.skills)) {
    if (keep(entry)) kept.skills[name] = entry;
  }
  return kept;
};

export const isApproved = (
  lock: Lockfile,
  name: string,
  content: { source: string; path: string; integrity: string },
): boolean => {
  const entry = lock.skills[name];
  return entry !== undefined && sameSkill(entry, content) && entry.integrity === content.integrity;
};

interface SerializedEntry {
  source: string;
  branch?: string | undefined;
  path: string;
  root?: string | undefined;
  commit?: string | undefined;
  integrity: string;
  track: "auto" | "pin";
  pinnedAs?: string | undefined;
  tag?: string | undefined;
  copy?: true | undefined;
  agents?: AgentId[] | undefined;
  copyPath?: string | undefined;
  review?: Review | undefined;
  disabled?: true | undefined;
}

const serializeReview = ({
  acceptedRules,
  external,
}: {
  acceptedRules?: string[] | undefined;
  external?: ExternalVerdict | undefined;
}): Review => ({
  ...(acceptedRules === undefined ? {} : { acceptedRules }),
  ...(external === undefined
    ? {}
    : {
        external: {
          tool: external.tool,
          version: external.version,
          result: external.result,
          findings: external.findings,
        },
      }),
});

export const serializeLock = (lock: Lockfile): string => {
  const skills = skillTable<SerializedEntry>();
  for (const name of Object.keys(lock.skills).toSorted()) {
    const entry = lock.skills[name]!;
    skills[name] = {
      source: entry.source,
      branch: entry.branch,
      path: entry.path,
      root: entry.root,
      commit: entry.commit,
      integrity: entry.integrity,
      track: entry.track,
      pinnedAs: entry.pinnedAs,
      tag: entry.tag,
      copy: entry.copy,
      agents: entry.agents,
      copyPath: entry.copyPath,
      review: entry.review === undefined ? undefined : serializeReview(entry.review),
      disabled: entry.disabled,
    };
  }
  return `${JSON.stringify({ lockfileVersion: 2, skills }, null, 2)}\n`;
};

// Git reads an argument that starts with `-` as an option, and any other scheme or
// `<transport>::` runs a remote helper.
const SOURCE_SHAPES = [
  /^local:./u,
  /^(?:https|ssh|file):\/\/./u,
  /^(?:[^-@/:][^@/:]*@)?(?:\[[^\]-][^\]]*\]|[^-@/:[][^@/:]*):(?!:|\/\/)./u,
];

const hasNormalizedSegments = (path: string): boolean =>
  path.split("/").every((segment) => !["", ".", ".."].includes(segment));

export const INTEGRITY = /^sha256-[A-Za-z0-9+/]{43}=$/u;

const RULE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

const ReviewSchema = z
  .object({
    acceptedRules: z
      .array(
        z
          .string()
          .regex(RULE_ID, { error: "acceptedRules must hold rule ids such as curl-pipe-shell" }),
      )
      .nonempty({ error: "acceptedRules must name at least one rule" })
      .optional(),
    external: z
      .object({
        tool: z.string().min(1),
        version: z.string().min(1),
        result: z.string().min(1),
        findings: z.number().int().nonnegative(),
      })
      .optional(),
  })
  .refine((review) => review.acceptedRules !== undefined || review.external !== undefined, {
    error: "review must contain acceptedRules or external",
  });

// Zod reports the first invalid key. Check specific errors before generic fields.
const ENTRY_FIELDS = {
  track: z.enum(["auto", "pin"], {
    error: (issue) =>
      issue.input === undefined
        ? "missing track, expected auto or pin"
        : `unknown track ${JSON.stringify(issue.input)}, expected auto or pin`,
  }),
  integrity: z
    .string({ error: "missing integrity" })
    .regex(INTEGRITY, { error: "integrity must be sha256-<base64>" }),
  source: z.string().refine((source) => SOURCE_SHAPES.some((shape) => shape.test(source)), {
    error: "source must be local:<path>, an https, ssh, or file URL, or user@host:path",
  }),
  branch: z.string().optional(),
  path: z.string(),
  root: z
    .string()
    .refine(
      (root) =>
        !root.includes("\\") &&
        !posix.isAbsolute(root) &&
        !win32.isAbsolute(root) &&
        hasNormalizedSegments(root),
      { error: "root must be a normalized directory inside the source" },
    )
    .optional(),
  commit: z
    .string()
    .regex(COMMIT_HASH, { error: "commit must be a 40- or 64-character lowercase hex hash" })
    .optional(),
  pinnedAs: z.string().optional(),
  tag: z.string().optional(),
  copy: z.literal(true).optional(),
  agents: z
    .array(z.enum(AGENT_IDS))
    .nonempty({ error: "agents must name at least one agent" })
    .optional(),
  copyPath: z
    .string()
    .refine(
      (path) =>
        path === "." ||
        (!path.includes("\\") &&
          !posix.isAbsolute(path) &&
          !win32.isAbsolute(path) &&
          hasNormalizedSegments(path)),
      { error: "Use a normalized project-relative destination root for copyPath" },
    )
    .optional(),
};

const DISABLED = z.literal(true, { error: "disabled must be true or absent" }).optional();

const onePlacement = (entry: {
  copy?: true | undefined;
  agents?: unknown;
  copyPath?: unknown;
}): boolean =>
  entry.copy === undefined || (entry.agents === undefined) !== (entry.copyPath === undefined);

const ONE_PLACEMENT = { error: "Set exactly one of agents or copyPath when copy is true" };

// Version 1 recorded agents only for agent copies and had no review.
const EntryV1Schema = z
  .object({ ...ENTRY_FIELDS, disabled: DISABLED })
  .refine(
    (entry) =>
      entry.copy !== undefined || (entry.agents === undefined && entry.copyPath === undefined),
    { error: "Set copy to true when an entry contains agents or copyPath" },
  )
  .refine(onePlacement, ONE_PLACEMENT);

const EntrySchema = z
  .object({ ...ENTRY_FIELDS, review: ReviewSchema.optional(), disabled: DISABLED })
  .refine((entry) => entry.copy !== undefined || entry.copyPath === undefined, {
    error: "Set copy to true when an entry contains copyPath",
  })
  .refine(onePlacement, ONE_PLACEMENT);

// One path segment: not empty, not `.` or `..`, no separator. Looser than STANDARD_NAME in
// skill/name.ts, which only warns: fallback names such as `My_Skill` still install.
const SKILL_NAME = /^(?!\.\.?$)[^/\\]+$/u;

export const isLockfileName = (name: string): boolean => SKILL_NAME.test(name);

const VersionSchema = z.object({
  lockfileVersion: z.literal([1, 2], {
    error: (issue) =>
      issue.input === undefined
        ? "missing lockfileVersion"
        : `unsupported lockfile version ${JSON.stringify(issue.input)}`,
  }),
});

const SkillsSchema = z.object({ skills: z.record(z.string(), z.unknown()).default({}) });

const EntrySchemas = { 1: EntryV1Schema, 2: EntrySchema };

export class LockfileError extends Error {
  override name = "LockfileError";

  constructor(
    readonly file: string,
    readonly entry: string | undefined,
    readonly problem: string,
    options?: ErrorOptions,
  ) {
    super(`${file}: ${entry === undefined ? "" : `${entry}: `}${problem}`, options);
  }
}

export class LockfileConflictError extends LockfileError {
  constructor(file: string, options?: ErrorOptions) {
    super(file, undefined, "has merge conflict markers from Git", options);
  }
}

const parseError = (file: string, error: z.ZodError, skill?: string): LockfileError => {
  const issue = error.issues[0]!;
  const entry = skill ?? (issue.path[0] === "skills" ? String(issue.path[1]) : undefined);
  return new LockfileError(file, entry, issue.message, { cause: error });
};

const lockEntry = (entry: z.infer<typeof EntrySchema>): LockEntry => ({
  source: entry.source,
  ...(entry.branch === undefined ? {} : { branch: entry.branch }),
  path: entry.path,
  ...(entry.root === undefined ? {} : { root: entry.root }),
  ...(entry.commit === undefined ? {} : { commit: entry.commit }),
  integrity: entry.integrity,
  track: entry.track,
  ...(entry.pinnedAs === undefined ? {} : { pinnedAs: entry.pinnedAs }),
  ...(entry.tag === undefined ? {} : { tag: entry.tag }),
  ...(entry.copy === undefined ? {} : { copy: entry.copy }),
  ...(entry.agents === undefined ? {} : { agents: entry.agents }),
  ...(entry.copyPath === undefined ? {} : { copyPath: entry.copyPath }),
  ...(entry.review === undefined ? {} : { review: serializeReview(entry.review) }),
  ...(entry.disabled === undefined ? {} : { disabled: entry.disabled }),
});

// A JSON string holds no raw newline, so no line of a valid lockfile starts with a marker.
const CONFLICT_MARKER = /^(?:<{7}|\|{7}|={7}|>{7})(?:\s|$)/mu;

export const parseLock = (text: string, file: string): Lockfile => {
  if (!text.trim()) return emptyLock();
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    if (CONFLICT_MARKER.test(text)) throw new LockfileConflictError(file, { cause: e });
    throw new LockfileError(file, undefined, (e as Error).message, { cause: e });
  }
  const version = VersionSchema.safeParse(raw);
  if (!version.success) throw parseError(file, version.error);
  const shape = SkillsSchema.safeParse(raw);
  if (!shape.success) throw parseError(file, shape.error);
  const entrySchema: z.ZodType<z.infer<typeof EntrySchema>> =
    EntrySchemas[version.data.lockfileVersion];
  // Zod builds a record on a plain object, which drops a skill named `__proto__`, so the names
  // come from the parsed JSON.
  const rawSkills = (raw as { skills?: Record<string, unknown> }).skills ?? {};
  const skills = skillTable<LockEntry>();
  for (const [name, value] of Object.entries(rawSkills)) {
    if (!isLockfileName(name))
      throw new LockfileError(file, JSON.stringify(name), "invalid skill name");
    const entry = entrySchema.safeParse(value);
    if (!entry.success) throw parseError(file, entry.error, name);
    skills[name] = lockEntry(entry.data);
  }
  return { lockfileVersion: 2, skills };
};

const readLockFile = async (
  scope: Scope,
  file: string,
): Promise<{ lock: Lockfile; exists: boolean }> => {
  try {
    const lock = parseLock(await readFile(file, "utf8"), file);
    for (const [name, entry] of Object.entries(lock.skills)) {
      if (!entry.copyPath) continue;
      if (scope === "global") {
        throw new LockfileError(file, name, "path copies require project scope");
      }
      await pathCopyTarget(name, entry.copyPath).catch((e: Error) => {
        throw new LockfileError(file, name, e.message, { cause: e });
      });
    }
    return { lock, exists: true };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return { lock: emptyLock(), exists: false };
  }
};

export const readLock = async (scope: Scope): Promise<Lockfile> =>
  (await readLockFile(scope, lockPath(scope))).lock;

export const loadLock = async (scope: Scope): Promise<LoadedLockfile> => {
  const file = lockPath(scope);
  return { scope, file, ...(await readLockFile(scope, file)) };
};

// What `writeLock` would replace: the file as read, or the in-memory lockfile when none exists yet.
export const lockfileText = async (loaded: LoadedLockfile): Promise<string> =>
  loaded.exists ? await readFile(loaded.file, "utf8") : serializeLock(loaded.lock);

export const writeLock = async ({
  file,
  lock,
}: Pick<LoadedLockfile, "file" | "lock">): Promise<void> => {
  await mkdir(dirname(file), { recursive: true });
  await writeFileAtomic(file, serializeLock(lock));
};
