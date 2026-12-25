import prettyBytes from "pretty-bytes";
import { onPath } from "../core/install/agents.ts";
import { byPath, decodeText, isSymlink, type SkillFile } from "../core/skill/files.ts";
import type { Finding } from "../core/scan/index.ts";
import type { Changes } from "../core/source/index.ts";
import { fileLabel, renderFindingSections } from "./report.ts";
import {
  block,
  blue,
  bold,
  colorOn,
  dim,
  escapeControl,
  escapeLine,
  green,
  joinText,
  recolored,
  red,
  safe,
  type SafeText,
} from "./style.ts";
import { log } from "./log.ts";

export interface PagedSkill {
  name: string;
  files: SkillFile[];
  findings: Finding[];
  diff?: Pick<Changes, "stat" | "patch"> | undefined;
}

export type Highlight = (path: string, text: string) => string;

export const numberLines: Highlight = (_path, text) =>
  text === ""
    ? ""
    : text
        .replace(/\n$/u, "")
        .split("\n")
        .map((line, index) => `${dim(String(index + 1).padStart(4)).painted} ${line}`)
        .join("\n");

const paintLine = (line: string): SafeText => {
  const text = block(line);
  if (line.startsWith("@@")) return blue(text);
  if (line.startsWith("+")) return green(text);
  return line.startsWith("-") ? red(text) : text;
};

export const colorDiff = (patch: string): SafeText =>
  joinText(patch.split("\n").map(paintLine), "\n");

const paintStatLine = (line: string): SafeText => {
  const [, head, added = "", removed = ""] = /^(.*\| *\d+ )(\+*)(-*)$/u.exec(line) ?? [];
  if (head === undefined) return block(line);
  return safe`${block(head)}${added && green(added)}${removed && red(removed)}`;
};

export const colorStat = (stat: string): SafeText =>
  joinText(stat.split("\n").map(paintStatLine), "\n");

const renderFile = (file: SkillFile, highlight: Highlight): string => {
  const path = escapeLine(file.path);
  const header = bold(fileLabel(file)).painted;
  const text = decodeText(file)?.text;
  const body = isSymlink(file.mode)
    ? dim(safe`→ ${block(file.content.toString("utf8"))}`).painted
    : text !== undefined
      ? highlight(path, escapeControl(text))
      : dim(`binary, ${prettyBytes(file.content.length)}`).painted;
  return body === "" ? header : `${header}\n${body}`;
};

const skillFirst = (a: SkillFile, b: SkillFile): number =>
  Number(b.path === "SKILL.md") - Number(a.path === "SKILL.md") || byPath(a, b);

export const READ_CHANGES = "Read the changes…";

// `Read the changes…` opens the diffs, and `Read all files…` the files with their findings.
export type SessionContent = "changes" | "files";

const renderChanges = ({ name, diff }: PagedSkill): string =>
  [
    bold(`==> ${name}`).painted,
    ...(diff ? [colorDiff((diff.patch || diff.stat).replace(/\n$/u, "")).painted] : []),
  ].join("\n\n");

const renderSkill = ({ name, files, findings }: PagedSkill, highlight: Highlight): string =>
  [
    bold(`==> ${name}`).painted,
    ...renderFindingSections(findings).map((section) => section.painted),
    ...files.toSorted(skillFirst).map((file) => renderFile(file, highlight)),
  ].join("\n\n");

export const renderSession = (
  skills: PagedSkill[],
  content: SessionContent,
  highlight: Highlight,
): string => {
  const sections = skills.map((skill) =>
    content === "changes" ? renderChanges(skill) : renderSkill(skill, highlight),
  );
  return `${sections.join("\n\n")}\n`;
};

export const pagerCommand = (
  env: Record<string, string | undefined>,
): { command: string; env: { LESS: string } } => ({
  command: env.PAGER || "less",
  env: { LESS: env.LESS ?? "R" },
});

const bat: Highlight = (path, text) => {
  const result = Bun.spawnSync(
    [
      "bat",
      `--file-name=${path}`,
      "--style=numbers",
      "--decorations=always",
      "--wrap=never",
      "--paging=never",
      `--color=${colorOn ? "always" : "never"}`,
    ],
    { stdin: Buffer.from(text), stdout: "pipe", stderr: "ignore" },
  );
  return result.success
    ? result.stdout.toString("utf8").replace(/\n$/u, "")
    : numberLines(path, text);
};

const page = async (text: string): Promise<boolean> => {
  const { command, env } = pagerCommand(process.env);
  try {
    const child = Bun.spawn(["sh", "-c", command], {
      stdin: Buffer.from(text),
      stdout: "inherit",
      stderr: "inherit",
      env: { ...process.env, ...env },
    });
    return (await child.exited) === 0;
  } catch {
    return false;
  }
};

export const pageSkills = async (skills: PagedSkill[], content: SessionContent): Promise<void> => {
  const session = renderSession(skills, content, onPath("bat") ? bat : numberLines);
  if (!(await page(session))) log.message(recolored(session));
};
