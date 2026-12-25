import { MASK, maskPath, maskText } from "./scan/redact.ts";
import type { SkillFile } from "./skill/files.ts";

export interface PatchLine {
  // "\" is Git's note that a file ends without a newline.
  sign: "+" | "-" | " " | "\\";
  text: string;
}

interface Hunk {
  // Git also quotes a nearby line after the range. It is left out, since it can hold a secret.
  range: string;
  lines: PatchLine[];
}

// The changes of one file, with the secrets in its names and lines masked.
export interface FilePatch {
  path: string;
  // The old name of a renamed or copied file.
  from: string | undefined;
  // What changed besides lines, such as "new file" or "binary file".
  notes: string[];
  // Git's lines above the first hunk.
  header: string[];
  hunks: Hunk[];
  // The size of a binary file before and after.
  bytes: [number, number] | undefined;
}

const HUNK = /^(@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@)/u;

const ESCAPED: Record<string, string> = {
  a: "\u0007",
  b: "\b",
  t: "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
};

// Git quotes an odd name like a C string, with each byte past ASCII in octal.
const unquote = (name: string): string =>
  name.includes("\\")
    ? Buffer.from(
        name.replaceAll(/\\([0-7]{3}|.)/gu, (_, code: string) =>
          code.length === 3
            ? String.fromCharCode(Number.parseInt(code, 8))
            : (ESCAPED[code] ?? code),
        ),
        "latin1",
      ).toString("utf8")
    : name;

const valueOf = (header: string[], key: string): string | undefined =>
  header.find((line) => line.startsWith(key))?.slice(key.length);

interface Names {
  before: string;
  after: string;
}

const bare = (name: string): string => name.replace(/^"([\s\S]*)"$/u, "$1");

// The names as Git wrote them, without the quotes around an odd one.
const namesOf = (header: string[]): Names => {
  const before = valueOf(header, "rename from ") ?? valueOf(header, "copy from ");
  const after = valueOf(header, "rename to ") ?? valueOf(header, "copy to ");
  if (before !== undefined && after !== undefined) {
    return { before: bare(before), after: bare(after) };
  }
  // Without a rename, both halves of `a/<path> b/<path>` have the same length.
  const pair = valueOf(header, "diff --git ") ?? "";
  const name = bare(pair.slice(0, (pair.length - 1) / 2)).slice("a/".length);
  return { before: name, after: name };
};

const written = (name: string): string => (/[\p{Cc}"\\]/u.test(name) ? JSON.stringify(name) : name);

// Git's lines with each name in them written from its own masked form. One name can be a part of the
// other, so replacing a name in the finished line could leave a part of the other one.
const maskedHeader = (header: string[], from: string, path: string): string[] => {
  const [before, after] = [written(`a/${from}`), written(`b/${path}`)];
  const none = "/dev/null";
  const fields: [start: string, line: (line: string) => string][] = [
    ["diff --git ", () => `diff --git ${before} ${after}`],
    ["rename from ", () => `rename from ${written(from)}`],
    ["rename to ", () => `rename to ${written(path)}`],
    ["copy from ", () => `copy from ${written(from)}`],
    ["copy to ", () => `copy to ${written(path)}`],
    ["--- ", (line) => (line === `--- ${none}` ? line : `--- ${before}`)],
    ["+++ ", (line) => (line === `+++ ${none}` ? line : `+++ ${after}`)],
    [
      "Binary files ",
      (line) =>
        `Binary files ${line.startsWith(`Binary files ${none} `) ? none : before} and ${line.endsWith(` ${none} differ`) ? none : after} differ`,
    ],
  ];
  return header.map((line) => fields.find(([start]) => line.startsWith(start))?.[1](line) ?? line);
};

const isBinary = (header: string[]): boolean => valueOf(header, "Binary files ") !== undefined;

const notesOf = (header: string[], from: string): string[] => {
  const added = valueOf(header, "new file mode ");
  const mode = valueOf(header, "new mode ");
  const renamed = valueOf(header, "rename from ");
  const copied = valueOf(header, "copy from ");
  return [
    ...(added === undefined ? [] : [added === "120000" ? "new symlink" : "new file"]),
    ...(valueOf(header, "deleted file mode ") === undefined ? [] : ["deleted"]),
    ...(renamed === undefined ? [] : [`renamed from ${from}`]),
    ...(copied === undefined ? [] : [`copied from ${from}`]),
    ...(mode === undefined ? [] : [mode === "100755" ? "now executable" : "no longer executable"]),
    ...(isBinary(header) ? ["binary file"] : []),
  ];
};

const patchLine = (line: string): PatchLine => {
  // With `diff.suppressBlankEmpty`, Git writes an empty unchanged line without its space.
  const sign = (line[0] ?? " ") as PatchLine["sign"];
  return { sign, text: line.slice(1) };
};

interface ReadHunk extends Hunk {
  // The first line of the hunk in each file.
  before: number;
  after: number;
}

type ReadFile = { header: string[]; hunks: ReadHunk[] };

// A removed "-- x" reads as "--- x", so only the counts in a hunk's range say where it ends.
const readFiles = (patch: string): ReadFile[] => {
  const files: ReadFile[] = [];
  let file: ReadFile | undefined;
  let old = 0;
  let current = 0;
  for (const line of patch.replace(/\n$/u, "").split("\n")) {
    const hunk = file?.hunks.at(-1);
    if (hunk && (old > 0 || current > 0 || line.startsWith("\\"))) {
      const read = patchLine(line);
      if (read.sign === " " || read.sign === "-") old--;
      if (read.sign === " " || read.sign === "+") current--;
      hunk.lines.push(read);
      continue;
    }
    const [, range, before, removed = "1", after, added = "1"] = HUNK.exec(line) ?? [];
    if (file && range !== undefined) {
      old = Number(removed);
      current = Number(added);
      file.hunks.push({ range, lines: [], before: Number(before), after: Number(after) });
    } else if (line.startsWith("diff --git ")) {
      file = { header: [line], hunks: [] };
      files.push(file);
    } else file?.header.push(line);
  }
  return files;
};

const linesOf = (file: SkillFile | undefined): string[] =>
  file ? maskText(file.content.toString("utf8")).split("\n") : [];

// An unchanged line can be a secret in one file only, such as when its label changed.
const unchangedLine = (text: string, masked: string[]): string => {
  const [first = text, second = first] = masked.filter((line) => line !== text);
  return first === second ? first : MASK;
};

// Git compares the files as they are, so a changed secret shows as a changed line. The text of each
// line comes from the masked file, and a line that is not in it is masked.
const maskHunk = (hunk: ReadHunk, before: string[], after: string[]): Hunk => {
  let old = hunk.before - 1;
  let current = hunk.after - 1;
  const lines = hunk.lines.map(({ sign, text }): PatchLine => {
    if (sign === "\\") return { sign, text };
    if (sign === "-") return { sign, text: before[old++] ?? MASK };
    if (sign === "+") return { sign, text: after[current++] ?? MASK };
    return {
      sign,
      text: unchangedLine(text, [before[old++] ?? MASK, after[current++] ?? MASK]),
    };
  });
  return { range: hunk.range, lines };
};

const maskFile = (
  { header, hunks }: ReadFile,
  before: Map<string, SkillFile>,
  after: Map<string, SkillFile>,
): FilePatch => {
  const names = namesOf(header);
  const [oldName, newName] = [unquote(names.before), unquote(names.after)];
  const [oldFile, newFile] = [before.get(oldName), after.get(newName)];
  const [oldLines, newLines] = hunks.length === 0 ? [[], []] : [linesOf(oldFile), linesOf(newFile)];
  const from = maskPath(oldName);
  const path = oldName === newName ? from : maskPath(newName);
  return {
    path,
    from: oldName === newName ? undefined : from,
    notes: notesOf(header, from),
    header: from === oldName && path === newName ? header : maskedHeader(header, from, path),
    hunks: hunks.map((hunk) => maskHunk(hunk, oldLines, newLines)),
    bytes: isBinary(header)
      ? [oldFile?.content.length ?? 0, newFile?.content.length ?? 0]
      : undefined,
  };
};

const byName = (files: SkillFile[]): Map<string, SkillFile> =>
  new Map(files.map((file) => [file.path, file]));

// A Git patch by file, with secrets masked. `before` and `after` hold the files it compares.
export const readPatch = (patch: string, before: SkillFile[], after: SkillFile[]): FilePatch[] => {
  const [old, current] = [byName(before), byName(after)];
  return readFiles(patch).map((file) => maskFile(file, old, current));
};

// Whether a mask that could stand for any text is on a changed line. A person has to read that text
// before they accept it, because it can be an instruction that only looks like a secret.
export const masksChange = (files: FilePatch[]): boolean =>
  files.some(({ hunks }) =>
    hunks.some(({ lines }) =>
      lines.some(({ sign, text }) => (sign === "+" || sign === "-") && text.includes(MASK)),
    ),
  );
