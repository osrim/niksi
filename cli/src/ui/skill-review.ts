import { extname } from "node:path";
import type { Finding } from "../core/scan/index.ts";
import { masksChange, type FilePatch, type PatchLine } from "../core/patch.ts";
import { MASK } from "../core/scan/redact.ts";
import { plural } from "../core/plural.ts";
import { ARCHIVE_EXTS } from "../core/scan/file-signature.ts";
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
import {
  block,
  dim,
  green,
  joinText,
  red,
  safe,
  skillName,
  type Printable,
  type SafeText,
} from "./style.ts";

const FRONTMATTER_KEYS = ["description", "allowed-tools"];

export const renderFrontmatter = (files: SkillFile[]): SafeText[] => {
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
    return text === "" ? [] : [block(`${key}: ${text}`)];
  });
};

type FileKind = "text" | "script" | "executable" | "binary" | "archive" | "symlink";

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
  return "text";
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
  const hosts = [...new Set(links.map((link) => hostOf(link.detail)))];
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

// The files that no finding names.
const renderOthers = (files: SkillFile[]): Printable[] => {
  const notable = files.filter((file) => kindOf(file) !== "text");
  const left = files.length - notable.length;
  const count = `${notable.length === 0 ? "" : "and "}${plural(left, "more file")} (list them with --verbose)`;
  return [...notable.map(fileLabel), ...(left === 0 ? [] : [count])];
};

const renderFlagged = (
  skill: { name: string; files: SkillFile[] },
  stops: Finding[],
  summary: string | undefined,
): SafeText => {
  const named = new Set(stops.map((finding) => finding.file));
  const frontmatter = renderFrontmatter(skill.files);
  const others = renderOthers(skill.files.filter((file) => !named.has(file.path)));
  return joinText(
    [
      renderFindings(skill.name, stops, { fold: true }),
      ...(summary === undefined ? [] : ["", summary]),
      ...(frontmatter.length === 0 ? [] : ["", ...frontmatter]),
      ...(others.length === 0 ? [] : ["", ...others]),
    ],
    "\n",
  );
};

// What an update changes: the revision range, the git diff stat, and the diff by file.
export interface SkillChange {
  range: string;
  stat: string;
  patch: FilePatch[];
}

// What a change can take on screen before its diff stat stands in for it.
const SHORT_LINES = 10;
const SHORT_LENGTH = 4000;

const changedLines = ({ hunks }: FilePatch): PatchLine[] =>
  hunks.flatMap(({ lines }) => lines.filter(({ sign }) => sign === "+" || sign === "-"));

const isShort = (patch: FilePatch[]): boolean => {
  const files = patch.map(changedLines);
  const count = files.reduce((sum, lines) => sum + Math.max(1, lines.length), 0);
  const length = files.flat().reduce((sum, { text }) => sum + text.length, 0);
  return count <= SHORT_LINES && length <= SHORT_LENGTH;
};

// A changed line can differ only in the spaces at its end, so each of them shows as a dot. Two of
// them break a line in Markdown.
const markTrailing = (text: string): string => {
  const kept = text.trimEnd();
  return kept + text.slice(kept.length).replaceAll(/[^\p{Cc}\p{Cf}]/gu, "·");
};

const renderLine = ({ sign, text }: PatchLine): SafeText => {
  const row = text === "" ? safe`${sign}` : safe`${sign} ${markTrailing(text)}`;
  if (sign === "\\") return dim(row);
  return sign === "+" ? green(row) : red(row);
};

const renderFilePatch = ({ path, notes, hunks }: FilePatch): SafeText[] => [
  notes.length === 0 ? safe`${path}` : safe`${path} ${dim(`(${notes.join(", ")})`)}`,
  ...hunks.flatMap(({ lines }) => lines.filter(({ sign }) => sign !== " ")).map(renderLine),
];

// Where to read what the changed lines leave out.
interface ReadingHints {
  // A change that is too long to show.
  howToRead: string;
  // The text under a mask. The report masks it too.
  howToReadMasked: string;
}

const renderEdits = (
  { stat, patch }: SkillChange,
  { howToRead, howToReadMasked }: ReadingHints,
): SafeText[] => {
  if (patch.length > 0 && isShort(patch)) {
    return [
      ...patch.flatMap(renderFilePatch),
      ...(masksChange(patch) ? [safe`${MASK} hides changed text. ${howToReadMasked}`] : []),
    ];
  }
  return [
    stat === "" ? dim("No file changes.") : colorStat(stat),
    ...(patch.length === 0 ? [] : [dim(`Too long to show here. ${howToRead}`)]),
  ];
};

export const unchangedLine = (count: number): string =>
  `${plural(count, "finding")} unchanged since install`;

interface ChangeParts extends ReadingHints {
  stops: Finding[];
  summary: string | undefined;
  unchanged: Finding[];
  listUnchanged: boolean;
}

// An update shows the change in place of the inventory: range and changed lines, no file list.
const renderChange = (
  name: string,
  change: SkillChange,
  { stops, summary, unchanged, listUnchanged, ...hints }: ChangeParts,
): SafeText => {
  const edits = renderEdits(change, hints);
  const head = safe`${skillName(name)}: ${change.range}`;
  const fold = unchanged.length === 0 ? undefined : unchangedLine(unchanged.length);
  if (stops.length === 0 && (fold === undefined || !listUnchanged)) {
    const facts = [summary ?? (fold ? "no new findings" : "no findings"), ...(fold ? [fold] : [])];
    return joinText([safe`${head}, ${facts.join(", ")}`, ...edits], "\n");
  }
  return joinText(
    [
      joinText([head, ...edits], "\n"),
      ...renderFindingSections(stops, { fold: !listUnchanged }),
      ...(summary === undefined ? [] : [summary]),
      ...(fold === undefined ? [] : [fold]),
      ...(listUnchanged ? renderFindingSections(unchanged) : []),
    ],
    "\n\n",
  );
};

export const renderSkillChange = (
  name: string,
  change: SkillChange,
  findings: Finding[],
  { verbose = false, unchanged = [] as Finding[], howToRead = "", howToReadMasked = "" } = {},
): SafeText => {
  const shared = { unchanged, howToRead, howToReadMasked };
  if (verbose) {
    const parts = { stops: findings, summary: undefined, listUnchanged: true, ...shared };
    return renderChange(name, change, parts);
  }
  const summary = infoSummary(findings.filter((finding) => finding.severity === "info"));
  const stops = findings.filter((finding) => finding.severity !== "info");
  return renderChange(name, change, { stops, summary, listUnchanged: false, ...shared });
};

export const renderSkillReview = (
  skill: { name: string; files: SkillFile[] },
  findings: Finding[],
): SafeText => {
  const summary = infoSummary(findings.filter((finding) => finding.severity === "info"));
  const stops = findings.filter((finding) => finding.severity !== "info");
  if (stops.length > 0) return renderFlagged(skill, stops, summary);
  return safe`${skillName(skill.name)}: ${summary ?? "no findings"} (${fileCounts(skill.files)})`;
};
