import { readLock, splitDisabled, type Lockfile } from "../install/lockfile.ts";
import { resolveScope } from "../install/scope.ts";

export const SKILLS_HELPER = "__complete-skills";

const enabledNames = (lock: Lockfile): string[] => Object.keys(splitDisabled(lock).enabled.skills);

// The commands whose skill arguments name lockfile entries, with the entries each one offers.
const RECORDED_SKILLS: Record<string, (lock: Lockfile) => string[]> = {
  enable: (lock) => Object.keys(splitDisabled(lock).disabled.skills),
  disable: enabledNames,
  update: enabledNames,
  remove: (lock) => Object.keys(lock.skills),
};

export const completesRecordedSkills = (command: string): boolean =>
  Object.hasOwn(RECORDED_SKILLS, command);

const offered = (lock: Lockfile, command: string): string[] =>
  completesRecordedSkills(command) ? RECORDED_SKILLS[command]!(lock) : [];

export const skillCandidates = (lock: Lockfile, command: string, words: string[]): string[] =>
  offered(lock, command)
    .filter((name) => !words.includes(name))
    .toSorted();

export const completeSkills = async (command: string, words: string[]): Promise<string[]> => {
  try {
    const scope =
      resolveScope(
        {
          global: words.includes("-g") || words.includes("--global"),
          project: words.includes("-p") || words.includes("--project"),
        },
        () => {},
      ) ?? "project";
    return skillCandidates(await readLock(scope), command, words);
  } catch {
    return [];
  }
};
