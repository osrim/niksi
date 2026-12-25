import type { FilePatch } from "./patch.ts";
import { plural } from "./plural.ts";

// The stat shows in a frame, which wraps its content 6 columns short of the 80-column default.
const STAT_WIDTH = 74;
const STAT_NAME_WIDTH = 50;

const most = (counts: number[]): number => counts.reduce((max, count) => Math.max(max, count), 0);

const counted = ({ hunks }: FilePatch, sign: "+" | "-"): number =>
  hunks.reduce((sum, { lines }) => sum + lines.filter((line) => line.sign === sign).length, 0);

const oneRow = (name: string): string => (/\p{Cc}/u.test(name) ? JSON.stringify(name) : name);

// What Git's --stat shows, made from the masked names: Git cuts a long name, and so could cut a
// secret in it to a part that no rule knows.
export const statOf = (files: FilePatch[]): string => {
  const rows = files.map((file) => {
    const name = oneRow(file.from === undefined ? file.path : `${file.from} => ${file.path}`);
    return {
      name:
        name.length > STAT_NAME_WIDTH
          ? `…${name.slice(1 - STAT_NAME_WIDTH).replace(/^[\uDC00-\uDFFF]/u, "")}`
          : name,
      added: counted(file, "+"),
      removed: counted(file, "-"),
      bytes: file.bytes,
    };
  });
  const width = most(rows.map(({ name }) => name.length));
  const highest = most(rows.map(({ added, removed }) => added + removed));
  const digits = String(highest).length;
  const room = STAT_WIDTH - width - digits - "  |  ".length;
  const bar = (sign: string, count: number): string =>
    sign.repeat(highest <= room ? count : Math.ceil((count * (room - 1)) / highest));
  const lines = rows.map(({ name, added, removed, bytes }) => {
    const size = bytes
      ? `Bin ${bytes[0]} -> ${bytes[1]} bytes`
      : `${String(added + removed).padStart(digits)} ${bar("+", added)}${bar("-", removed)}`;
    return ` ${name.padEnd(width)} | ${size}`.trimEnd();
  });
  const total = (sign: "added" | "removed"): number =>
    rows.reduce((sum, row) => sum + row[sign], 0);
  const totals = [
    plural(files.length, "file changed", "files changed"),
    plural(total("added"), "insertion(+)", "insertions(+)"),
    plural(total("removed"), "deletion(-)", "deletions(-)"),
  ];
  return files.length === 0 ? "" : [...lines, ` ${totals.join(", ")}`].join("\n");
};
