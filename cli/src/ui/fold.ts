import { maskPath } from "../core/scan/redact.ts";
import type { Finding } from "../core/scan/index.ts";
import { dim, safe, type SafeText } from "./style.ts";

// Plain names only. A hidden file and a name that starts with a space are not plain.
const PLAIN_PATH = /^(?:(?![ .])[\w .@+-]+\/)*(?![ .])[\w .@+-]*(?<extension>\.[A-Za-z0-9]+)$/u;

// Findings with the same key share one line, which names the extension and the directory. Only a
// file that is ordinary in every way below has a key, so whatever else the scan knows of a file,
// now or later, keeps it on its own line. `rows` counts the findings of the file, of any rule.
export const foldKey = (finding: Finding, rows: number): string | undefined => {
  const { rule, detail, severity, confidence, accepted, file, about } = finding;
  const extension = PLAIN_PATH.exec(file ?? "")?.groups?.extension;
  const ordinary =
    rule === "binary" &&
    detail === "binary file" &&
    severity === "warn" &&
    confidence === "high" &&
    !accepted &&
    rows === 1 &&
    about !== undefined &&
    !about.member &&
    !about.program &&
    !about.notReal &&
    about.traits.length === 0 &&
    extension !== undefined;
  return ordinary ? `${directoryOf(file!)}\0${extension}` : undefined;
};

const directoryOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1) || "./";

export const foldedLine = (path: string, count: number): SafeText => {
  const extension = path.slice(path.lastIndexOf("."));
  return safe`${count} ${extension} files in ${maskPath(directoryOf(path))} ${dim("(list them with --verbose)")}`;
};
