import { basename, dirname } from "node:path";
import { Glob } from "bun";
import { lsTreeEntries, readBlobs } from "./git.ts";
import { MODE_GITLINK } from "../skill/files.ts";
import { parseFrontmatter } from "../skill/frontmatter.ts";
import { isValidSkillName, slugifySkillName } from "../skill/name.ts";

export interface DiscoveredSkill {
  name: string;
  path: string;
  description?: string;
  warnings?: string[];
  ambiguous?: boolean;
  shadowed?: boolean;
}

export const pathInRoot = (root: string | undefined, path: string): string =>
  root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;

export const selector = (skill: DiscoveredSkill): string =>
  skill.ambiguous ? skill.path : skill.name;

const MAX_DEPTH = 5;

const CONVENTIONAL_LAYOUT = new Glob("skills/*/SKILL.md");

const PLUGIN_LAYOUT = new Glob("plugins/*/skills/*/SKILL.md");

const MAX_DESCRIPTION = 1024;

const standardWarnings = (name: string, fromFallback: boolean, description?: string): string[] => {
  const warnings: string[] = [];
  if (!isValidSkillName(name)) {
    warnings.push(
      `${name}: invalid skill name. Use lowercase letters, digits, and single hyphens.` +
        (fromFallback ? " Add `name:` to SKILL.md." : ""),
    );
  }
  if (description && description.length > MAX_DESCRIPTION) {
    warnings.push(
      `${name}: description has ${description.length} characters. Limit: ${MAX_DESCRIPTION}.`,
    );
  }
  return warnings;
};

const skillDirs = (paths: string[]): string[] => {
  if (paths.includes("SKILL.md")) return [""];

  if (paths.some((path) => CONVENTIONAL_LAYOUT.match(path))) {
    return paths
      .filter((path) => CONVENTIONAL_LAYOUT.match(path) || PLUGIN_LAYOUT.match(path))
      .map((path) => dirname(path));
  }

  const candidates = paths
    .filter((path) => basename(path) === "SKILL.md")
    .map((path) => dirname(path))
    .filter((dir) => {
      const segments = dir === "." ? [] : dir.split("/");
      if (segments.length > MAX_DEPTH) return false;
      return !segments.some((segment) => segment.startsWith(".") || segment === "node_modules");
    })
    .toSorted((a, b) => a.length - b.length);

  const kept: string[] = [];
  for (const dir of candidates) {
    if (!kept.some((parent) => dir.startsWith(`${parent}/`))) kept.push(dir);
  }
  return kept;
};

export const discoverIn = async (
  paths: string[],
  read: (paths: string[]) => Promise<Buffer[]>,
  fallbackName: string,
  root = "",
): Promise<DiscoveredSkill[]> => {
  const prefix = root ? `${root}/` : "";
  const inRoot = root ? paths.filter((path) => path.startsWith(prefix)) : paths;
  const dirs = skillDirs(inRoot.map((path) => path.slice(prefix.length)));
  const rootName = root ? basename(root) : fallbackName;

  const contents = await read(
    dirs.map((dir) => (dir === "" ? `${prefix}SKILL.md` : `${prefix}${dir}/SKILL.md`)),
  );

  const skills = dirs.map((dir, index): DiscoveredSkill => {
    const text = contents[index]!.toString("utf8");
    let frontmatter: Record<string, unknown> = {};
    let malformed = false;
    try {
      frontmatter = parseFrontmatter(text);
    } catch {
      malformed = true;
    }
    const fallback = dir === "" ? rootName : basename(dir);
    const declared = frontmatter["name"];
    const slug = typeof declared === "string" ? slugifySkillName(declared) : "";
    const name = slug || fallback;
    const declaredDescription = frontmatter["description"];
    const description =
      typeof declaredDescription === "string" && declaredDescription
        ? declaredDescription
        : undefined;
    const warnings = standardWarnings(name, typeof declared !== "string", description);
    if (malformed) warnings.unshift(`${name}: invalid YAML in SKILL.md frontmatter.`);
    const skill: DiscoveredSkill = { name, path: dir === "" ? root : `${prefix}${dir}` };
    if (description !== undefined) skill.description = description;
    if (warnings.length > 0) skill.warnings = warnings;
    return skill;
  });

  markShadowedPluginSkills(skills, dirs);
  const listed = skills.filter((skill) => skill.shadowed !== true);
  const countByName = new Map<string, number>();
  for (const skill of listed) countByName.set(skill.name, (countByName.get(skill.name) ?? 0) + 1);
  for (const skill of listed) if (countByName.get(skill.name)! > 1) skill.ambiguous = true;

  return skills.toSorted((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
};

const markShadowedPluginSkills = (skills: DiscoveredSkill[], dirs: string[]): void => {
  const inLayout = (glob: Glob, index: number): boolean => glob.match(`${dirs[index]}/SKILL.md`);
  const conventional = new Set(
    skills.filter((_, index) => inLayout(CONVENTIONAL_LAYOUT, index)).map((skill) => skill.name),
  );
  for (const [index, skill] of skills.entries()) {
    if (inLayout(PLUGIN_LAYOUT, index) && conventional.has(skill.name)) skill.shadowed = true;
  }
};

export const discoverSkills = async (
  clone: string,
  rev: string,
  repoName: string,
  root = "",
): Promise<DiscoveredSkill[]> => {
  const entries = (await lsTreeEntries(clone, rev, root)).filter(
    (entry) => entry.mode !== MODE_GITLINK,
  );
  const oidByPath = new Map(entries.map((entry) => [entry.path, entry.oid]));
  return discoverIn(
    entries.map((entry) => entry.path),
    (paths) =>
      readBlobs(
        clone,
        paths.map((path) => oidByPath.get(path)!),
      ),
    repoName,
    root,
  );
};
