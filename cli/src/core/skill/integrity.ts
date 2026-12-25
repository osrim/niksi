import { createHash } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { byPath, isSkillContent, readDirFiles, type SkillFile } from "./files.ts";

const INTEGRITY_PREFIX = "sha256-";

export const integrityHex = (integrity: string): string => {
  if (!integrity.startsWith(INTEGRITY_PREFIX)) throw new Error(`not an integrity: ${integrity}`);
  return Buffer.from(integrity.slice(INTEGRITY_PREFIX.length), "base64").toString("hex");
};

export const integrityOf = (files: SkillFile[]): string => {
  const hash = createHash("sha256");
  for (const file of files.toSorted(byPath)) {
    hash.update(`${file.path}\0${file.mode}\0`);
    hash.update(createHash("sha256").update(file.content).digest());
    hash.update("\n");
  }
  return `${INTEGRITY_PREFIX}${hash.digest("base64")}`;
};

export const integrityOfDir = async (dir: string): Promise<string> =>
  integrityOf(await readDirFiles(dir));

const holdsUncoveredContent = async (dir: string): Promise<boolean> => {
  const entries = await readdir(dir, { withFileTypes: true });
  if (entries.length === 0) return true;
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!isSkillContent(entry.name)) return true;
      if (await holdsUncoveredContent(join(dir, entry.name))) return true;
    } else if (!entry.isFile() && !entry.isSymbolicLink()) return true;
  }
  return false;
};

// Integrity skips `.git`, `node_modules`, and empty directories, so a match alone does not say that
// a directory holds nothing else.
export const holdsOnly = async (dir: string, integrity: string): Promise<boolean> =>
  (await lstat(dir)).isDirectory() &&
  (await integrityOfDir(dir)) === integrity &&
  !(await holdsUncoveredContent(dir));
