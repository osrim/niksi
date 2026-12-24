import type { Finding, Severity } from "./index.ts";
import type { TextFile } from "./skill-text.ts";

const severityFor = ({ isEntry, isScript, kind }: TextFile): Severity => {
  if (isEntry) return "critical";
  return isScript || kind === "markdown" ? "warn" : "info";
};

export const invalidEncoding = (
  file: TextFile,
): Pick<Finding, "severity" | "detail"> | undefined => {
  if (!file.invalid) return undefined;
  const { offset, readAs } = file.invalid;
  return {
    severity: severityFor(file),
    detail: `not UTF-8 at byte ${offset}${readAs === "utf-16le" ? ", read as UTF-16LE" : ""}`,
  };
};
