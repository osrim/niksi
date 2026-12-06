import { extname } from "node:path";
import { wrapAnsi } from "fast-wrap-ansi";
import type { Finding } from "../core/scan/index.ts";
import { plural } from "../core/plural.ts";
import { ARCHIVE_EXTS } from "../core/scan/rules.ts";
import { asText, parseFrontmatter } from "../core/skill/frontmatter.ts";
import {
  decodeText,
  isSymlink,
  MODE_EXEC,
  startsWithShebang,
  type SkillFile,
} from "../core/skill/files.ts";
import { colorStat } from "./pager.ts";
import { fileLabel, renderFindings, renderFindingSections } from "./report.ts";
import { escapeControl, escapeLine, skillName } from "./style.ts";

const FRONTMATTER_KEYS = ["description", "allowed-tools"];

export const renderFrontmatter = (files: SkillFile[]): string[] => {
  const skill = files.find((file) => file.path === "SKILL.md");
  if (!skill) return [];
  let fields: Record<string, unknown>;
  try {
    fields = parseFrontmatter(skill.content.toString("utf8"));
  } catch {
    return [];
  }
  return FRONTMATTER_KEYS.flatMap((key) => {
    const value = fields[key];
    const text = Array.isArray(value) ? value.map(asText).join(", ") : asText(value);
    return text === "" ? [] : [`${key}: ${escapeControl(text)}`];
  });
};

type FileKind = "prose" | "script" | "executable" | "binary" | "archive" | "symlink" | "other";

const PROSE_EXTS = new Set([".md", ".txt"]);
const SCRIPT_EXTS = new Set([
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".py",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".rb",
  ".pl",
  ".ps1",
]);

const kindOf = (file: SkillFile): FileKind => {
  if (isSymlink(file.mode)) return "symlink";
  const ext = extname(file.path).toLowerCase();
  if (ARCHIVE_EXTS.has(ext)) return "archive";
  if (decodeText(file) === undefined) return file.mode === MODE_EXEC ? "executable" : "binary";
  if (SCRIPT_EXTS.has(ext) || startsWithShebang(file) || file.mode === MODE_EXEC) return "script";
  return PROSE_EXTS.has(ext) ? "prose" : "other";
};

const COUNTED: [FileKind, string, string][] = [
  ["script", "script", "scripts"],
  ["executable", "executable", "executables"],
  ["binary", "binary", "binaries"],
  ["archive", "archive", "archives"],
  ["symlink", "symlink", "symlinks"],
];

const fileCounts = (files: SkillFile[]): string => {
  const kinds = files.map(kindOf);
  const counted = COUNTED.flatMap(([kind, one, many]) => {
    const n = kinds.filter((found) => found === kind).length;
    return n === 0 ? [] : [plural(n, one, many)];
  });
  return [plural(files.length, "file", "files"), ...counted].join(", ");
};

const hostOf = (url: string): string => {
  try {
    return new URL(url.includes("://") ? url : `https://${url}`).host;
  } catch {
    return url;
  }
};

const linkSummary = (links: Finding[]): string => {
  const hosts = [...new Set(links.map((link) => escapeLine(hostOf(link.detail))))];
  return `${plural(links.length, "link", "links")} to ${plural(hosts.length, "host", "hosts")}: ${hosts.join(", ")}`;
};

export const infoSummary = (info: Finding[]): string | undefined => {
  const links = info.filter((finding) => finding.rule === "external-url");
  const others = info.length - links.length;
  if (links.length === 0) {
    return others === 0 ? undefined : plural(others, "info finding", "info findings");
  }
  if (others === 0) return linkSummary(links);
  return `${linkSummary(links)}, ${plural(others, "other info finding", "other info findings")}`;
};

const isNotable = (file: SkillFile, flaggedPaths: Set<string>): boolean =>
  kindOf(file) !== "prose" || flaggedPaths.has(file.path);

const renderFlagged = (
  skill: { name: string; files: SkillFile[] },
  stops: Finding[],
  summary: string | undefined,
): string => {
  const flaggedPaths = new Set(stops.flatMap((finding) => finding.file ?? []));
  const notable = skill.files.filter((file) => isNotable(file, flaggedPaths));
  const left = skill.files.length - notable.length;
  const frontmatter = renderFrontmatter(skill.files);
  return [
    renderFindings(skill.name, stops),
    ...(summary === undefined ? [] : ["", summary]),
    ...(frontmatter.length === 0 ? [] : ["", ...frontmatter]),
    "",
    ...notable.map(fileLabel),
    ...(left === 0
      ? []
      : [`and ${plural(left, "more file", "more files")} (list them with --verbose)`]),
  ].join("\n");
};

// What an update changes: the revision range and the git diff stat.
export interface SkillChange {
  range: string;
  stat: string;
}

const renderStat = (stat: string): string[] =>
  stat === "" ? [] : [colorStat(escapeControl(stat))];

export const unchangedLine = (count: number): string =>
  `${plural(count, "finding")} unchanged since install`;

interface ChangeParts {
  stops: Finding[];
  summary: string | undefined;
  unchanged: Finding[];
  listUnchanged: boolean;
}

// An update shows the change in place of the inventory: range and diff stat, no file list.
const renderChange = (
  name: string,
  change: SkillChange,
  { stops, summary, unchanged, listUnchanged }: ChangeParts,
  width: number,
): string => {
  const head = `${skillName(name)}: ${escapeLine(change.range)}`;
  const fold = unchanged.length === 0 ? undefined : unchangedLine(unchanged.length);
  if (stops.length === 0 && (fold === undefined || !listUnchanged)) {
    const facts = [summary ?? (fold ? "no new findings" : "no findings"), ...(fold ? [fold] : [])];
    return [wrapAnsi(`${head}, ${facts.join(", ")}`, width), ...renderStat(change.stat)].join("\n");
  }
  return [
    [head, ...renderStat(change.stat)].join("\n"),
    ...renderFindingSections(stops),
    ...(summary === undefined ? [] : [wrapAnsi(summary, width)]),
    ...(fold === undefined ? [] : [fold]),
    ...(listUnchanged ? renderFindingSections(unchanged) : []),
  ].join("\n\n");
};

export const renderSkillChange = (
  name: string,
  change: SkillChange,
  findings: Finding[],
  { verbose = false, width = (process.stdout.columns || 80) - 3, unchanged = [] as Finding[] } = {},
): string => {
  if (verbose) {
    const parts = { stops: findings, summary: undefined, unchanged, listUnchanged: true };
    return renderChange(name, change, parts, width);
  }
  const summary = infoSummary(findings.filter((finding) => finding.severity === "info"));
  const stops = findings.filter((finding) => finding.severity !== "info");
  return renderChange(name, change, { stops, summary, unchanged, listUnchanged: false }, width);
};

export const renderSkillReview = (
  skill: { name: string; files: SkillFile[] },
  findings: Finding[],
  width = (process.stdout.columns || 80) - 3,
): string => {
  const summary = infoSummary(findings.filter((finding) => finding.severity === "info"));
  const stops = findings.filter((finding) => finding.severity !== "info");
  if (stops.length > 0) return renderFlagged(skill, stops, summary && wrapAnsi(summary, width));
  const line = `${skillName(skill.name)}: ${summary ?? "no findings"} (${fileCounts(skill.files)})`;
  return wrapAnsi(line, width);
};
