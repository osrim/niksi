import type { SkillFile } from "../skill/files.ts";
import { namedPaths } from "./archive.ts";
import type { LocalLink } from "./confusable-host.ts";
import { fetchBefore } from "./linkify.ts";

export const bundledPaths = (files: SkillFile[]): Set<string> =>
  new Set(files.map((file) => file.path.toLowerCase()));

// A link without a scheme that names a bundled file, such as `Editor.app/Contents/Info.plist`, is
// a local path, unless a download command comes before it on its line.
export const bundledReference = (
  file: SkillFile,
  text: string,
  bundled: Set<string>,
): ((link: LocalLink) => boolean) => {
  const namesBundledFile = (name: string): boolean => {
    const path = name.split(/[?#]/u)[0]!.toLowerCase();
    return namedPaths(file, path).some((named) => bundled.has(named.toLowerCase()));
  };
  const fetched = fetchBefore(text);
  return (link) => link.schema === "" && namesBundledFile(link.text) && !fetched(link.index);
};
