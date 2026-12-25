import type { SkillFile } from "./skill/files.ts";
import { maskKeyBodies, redactLine } from "./scan/redact.ts";

export interface PatchLine {
  // "\" is Git's note that a file ends without a newline.
  sign: "+" | "-" | " " | "\\";
  text: string;
  // The line before it in the old file, in the new file, or in both.
  previous: string[];
}

interface Hunk {
  // Git also quotes a nearby line after the range. It is left out, since it can hold a secret.
  range: string;
  lines: PatchLine[];
}

export interface FilePatch {
  path: string;
  // What changed besides lines, such as "new file" or "binary file".
  notes: string[];
  // Git's lines above the first hunk.
  header: string[];
  hunks: Hunk[];
}

const HUNK = /^(@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@)/u;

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
  name.startsWith('"')
    ? Buffer.from(
        name
          .slice(1, -1)
          .replaceAll(/\\([0-7]{3}|.)/gu, (_, code: string) =>
            code.length === 3
              ? String.fromCharCode(Number.parseInt(code, 8))
              : (ESCAPED[code] ?? code),
          ),
        "latin1",
      ).toString("utf8")
    : name;

const valueOf = (header: string[], key: string): string | undefined =>
  header.find((line) => line.startsWith(key))?.slice(key.length);

const pathOf = (header: string[]): string => {
  const renamed = valueOf(header, "rename to ") ?? valueOf(header, "copy to ");
  if (renamed !== undefined) return unquote(renamed);
  // Without a rename, both halves of `a/<path> b/<path>` have the same length.
  const pair = valueOf(header, "diff --git ") ?? "";
  return unquote(pair.slice(0, (pair.length - 1) / 2)).slice(2);
};

const notesOf = (header: string[]): string[] => {
  const added = valueOf(header, "new file mode ");
  const mode = valueOf(header, "new mode ");
  const renamed = valueOf(header, "rename from ");
  const copied = valueOf(header, "copy from ");
  return [
    ...(added === undefined ? [] : [added === "120000" ? "new symlink" : "new file"]),
    ...(valueOf(header, "deleted file mode ") === undefined ? [] : ["deleted"]),
    ...(renamed === undefined ? [] : [`renamed from ${unquote(renamed)}`]),
    ...(copied === undefined ? [] : [`copied from ${unquote(copied)}`]),
    ...(mode === undefined ? [] : [mode === "100755" ? "now executable" : "no longer executable"]),
    ...(valueOf(header, "Binary files ") === undefined ? [] : ["binary file"]),
  ];
};

const patchLine = (line: string): PatchLine => {
  // With `diff.suppressBlankEmpty`, Git writes an empty unchanged line without its space.
  const sign = (line[0] ?? " ") as PatchLine["sign"];
  return { sign, text: line.slice(1), previous: [] };
};

interface ReadHunk extends Hunk {
  // The lines of the new file that the hunk covers.
  start: number;
  count: number;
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
    const [, range, before = "1", start, after = "1"] = HUNK.exec(line) ?? [];
    if (file && range !== undefined) {
      old = Number(before);
      current = Number(after);
      file.hunks.push({ range, lines: [], start: Number(start), count: current });
    } else if (line.startsWith("diff --git ")) {
      file = { header: [line], hunks: [] };
      files.push(file);
    } else file?.header.push(line);
  }
  return files;
};

// Every line of both files in order. The lines between hunks are the same in both, so they come
// from the new file.
const wholeFile = (hunks: ReadHunk[], text: string): PatchLine[] => {
  const unchanged = text.split("\n").map((line): PatchLine => patchLine(` ${line}`));
  const lines: PatchLine[] = [];
  let next = 0;
  for (const hunk of hunks) {
    // The range of a hunk without new lines names the line before it.
    const start = hunk.count === 0 ? hunk.start : hunk.start - 1;
    for (; next < start && next < unchanged.length; next++) lines.push(unchanged[next]!);
    for (const line of hunk.lines) lines.push(line);
    next = start + hunk.count;
  }
  for (; next < unchanged.length; next++) lines.push(unchanged[next]!);
  return lines;
};

// Reads each side without the other side's lines, so the signs cannot split a secret.
const readSides = (lines: PatchLine[]): void => {
  for (const other of ["+", "-"]) {
    const side = lines.filter(({ sign }) => sign !== other && sign !== "\\");
    const masked = maskKeyBodies(side.map(({ text }) => text));
    for (const [index, line] of side.entries()) {
      line.text = masked[index]!;
      line.previous.push(masked[index - 1] ?? "");
    }
  }
};

// A Git patch by file. `files` are the new files, which show whether a hunk lies inside a private
// key that starts above it.
export const readPatch = (patch: string, files: SkillFile[]): FilePatch[] => {
  const contents = new Map(files.map((file) => [file.path, file.content]));
  return readFiles(patch).map(({ header, hunks }) => {
    const path = pathOf(header);
    if (hunks.length > 0) {
      readSides(wholeFile(hunks, contents.get(path)?.toString("utf8") ?? ""));
    }
    return {
      path,
      notes: notesOf(header),
      header,
      hunks: hunks.map(({ range, lines }) => ({ range, lines })),
    };
  });
};

// The text of a line without its secrets, cut to `max` characters.
export const shownText = ({ text, previous }: PatchLine, max: number): string =>
  previous.reduce((shown, before) => redactLine(shown, before, max), text);
