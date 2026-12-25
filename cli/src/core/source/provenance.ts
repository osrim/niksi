import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { z } from "zod";
import { envPath, projectRoot, tildify, userHome, type Scope } from "../paths.ts";
import type { SkillFile } from "../skill/files.ts";
import { parseFrontmatter } from "../skill/frontmatter.ts";
import { parseCoordinate } from "./coordinate.ts";
import { npxFolder } from "./npx-folder.ts";

// Where another installer says a skill came from. `match.ts` checks it against the content.
export interface UpstreamHint {
  source: string;
  path?: string;
  pinned?: string;
  tree?: string;
  // The name in the source, when the installer rewrote it on disk.
  renamedFrom?: string;
  via: string;
}

const gitSource = (raw: string): string | undefined => {
  try {
    const coordinate = parseCoordinate(raw);
    if (coordinate.kind !== "git" || coordinate.skill || coordinate.ref || coordinate.tree) {
      return undefined;
    }
    return coordinate.repo;
  } catch {
    return undefined;
  }
};

const skillDir = (path: string): string | undefined => {
  const normalized = posix.normalize(path);
  if (posix.isAbsolute(normalized) || normalized === ".." || normalized.startsWith("../")) {
    return undefined;
  }
  return normalized === "." ? "" : normalized;
};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

const optional = <K extends string>(
  key: K,
  value: string | undefined,
): Partial<Record<K, string>> =>
  (value === undefined ? {} : { [key]: value }) as Partial<Record<K, string>>;

export const readSkillMd = (files: SkillFile[]): Record<string, unknown> => {
  const skill = files.find((file) => file.path === "SKILL.md");
  if (!skill) return {};
  try {
    return parseFrontmatter(skill.content.toString("utf8"));
  } catch {
    return {};
  }
};

// `gh skill install` writes these keys under `metadata` in SKILL.md. It writes only https
// repositories, so any other address came from someone else and is not cloned.
export const ghSkillHint = (files: SkillFile[]): UpstreamHint | undefined => {
  const metadata = readSkillMd(files)["metadata"];
  if (typeof metadata !== "object" || metadata === null) return undefined;
  const fields = metadata as Record<string, unknown>;
  const repo = text(fields["github-repo"]);
  const path = text(fields["github-path"]);
  const source = repo?.startsWith("https://") ? gitSource(repo) : undefined;
  const dir = path === undefined ? undefined : skillDir(path);
  if (source === undefined || dir === undefined) return undefined;
  return {
    source,
    path: dir,
    ...optional("pinned", text(fields["github-pinned"])),
    ...optional("tree", text(fields["github-tree-sha"])),
    via: "gh skill metadata",
  };
};

// `npx skills` writes versions 1 and 2 in the project and version 3 in ~/.agents, which gh skill shares.
const VersionSchema = z.object({
  version: z.literal([1, 2, 3], {
    error: (issue) =>
      issue.input === undefined
        ? "missing version"
        : `unsupported lockfile version ${JSON.stringify(issue.input)}`,
  }),
});

const SkillsSchema = z.object({
  skills: z.record(z.string(), z.unknown(), { error: "skills must be an object" }),
});

const EntrySchema = z.object({
  source: z.string(),
  sourceType: z.string(),
  sourceUrl: z.string().optional(),
  skillPath: z.string().optional(),
  skillName: z.string().optional(),
  ref: z.string().optional(),
  pinnedRef: z.string().optional(),
  skillFolderHash: z.string().optional(),
});

type SkillsLockEntry = z.infer<typeof EntrySchema>;

const GITHUB_SHORTHAND = /^[\w.-]+\/[\w.-]+$/u;

const entrySource = (entry: SkillsLockEntry): string | undefined => {
  const shorthand = entry.sourceType === "github" && GITHUB_SHORTHAND.test(entry.source);
  const github = `https://github.com/${entry.source}`;
  if (shorthand && (entry.sourceUrl === undefined || entry.sourceUrl === `${github}.git`)) {
    return github;
  }
  if (!["github", "gitlab", "git"].includes(entry.sourceType)) return undefined;
  return gitSource(entry.sourceUrl ?? entry.source);
};

const entryHint = (entry: SkillsLockEntry, via: string): UpstreamHint | undefined => {
  const source = entrySource(entry);
  if (source === undefined) return undefined;
  const path = entry.skillPath === undefined ? undefined : skillDir(posix.dirname(entry.skillPath));
  if (entry.skillPath !== undefined && path === undefined) return undefined;
  return {
    source,
    ...optional("path", path),
    ...optional("pinned", entry.pinnedRef ?? entry.ref),
    ...optional("tree", entry.skillFolderHash),
    ...optional("renamedFrom", entry.skillName),
    via,
  };
};

// `hints` is keyed by the names in the lockfile. `skillsLockHint` finds the one for a folder.
export interface SkillsLock {
  hints: Map<string, UpstreamHint>;
  problem?: string;
}

const unusable = (via: string, problem: string): SkillsLock => ({
  hints: new Map(),
  problem: `${via}: ${problem}`,
});

export const parseSkillsLock = (raw: string, via: string): SkillsLock => {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return unusable(via, "not valid JSON");
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return unusable(via, "not a JSON object");
  }
  const version = VersionSchema.safeParse(json);
  if (!version.success) return unusable(via, version.error.issues[0]!.message);
  const shape = SkillsSchema.safeParse(json);
  if (!shape.success) return unusable(via, shape.error.issues[0]!.message);
  const hints = new Map<string, UpstreamHint>();
  const malformed: string[] = [];
  // Zod drops a skill named `__proto__`, so the names come from the parsed JSON.
  const { skills } = json as z.infer<typeof SkillsSchema>;
  for (const [name, value] of Object.entries(skills)) {
    const entry = EntrySchema.safeParse(value);
    if (!entry.success) {
      malformed.push(name);
      continue;
    }
    const hint = entryHint(entry.data, via);
    if (hint) hints.set(name, hint);
  }
  if (malformed.length === 0) return { hints };
  const entries = malformed.length === 1 ? "invalid entry" : "invalid entries";
  return { hints, problem: `${via}: ${entries} for ${malformed.join(", ")}` };
};

// The lockfile holds the name that SKILL.md declares, and the folder a sanitized form of it. Two
// names can share a folder: the declared name says which one was installed last.
export const skillsLockHint = (
  hints: Map<string, UpstreamHint>,
  skill: { name: string; files: SkillFile[] },
): UpstreamHint | undefined => {
  const names = [...hints.keys()].filter((name) => npxFolder(name) === skill.name);
  const declared = readSkillMd(skill.files)["name"];
  const name =
    names.find((candidate) => candidate === declared) ??
    (hints.has(skill.name) || names.length !== 1 ? skill.name : names[0]!);
  return hints.get(name);
};

const globalLockPath = (): string => {
  const state = envPath("XDG_STATE_HOME", false);
  return state === undefined
    ? join(userHome(), ".agents", ".skill-lock.json")
    : join(state, "skills", ".skill-lock.json");
};

export const skillsLockPath = (scope: Scope): string =>
  scope === "project" ? join(projectRoot(), "skills-lock.json") : globalLockPath();

export const readSkillsLock = async (scope: Scope): Promise<SkillsLock> => {
  const file = skillsLockPath(scope);
  const via = scope === "project" ? "skills-lock.json" : tildify(file);
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    return code === "ENOENT" ? { hints: new Map() } : unusable(via, `cannot be read (${code})`);
  }
  return parseSkillsLock(raw, via);
};
