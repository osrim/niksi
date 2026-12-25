import { loadLock, recordLinkAgents, splitDisabled } from "../core/install/lockfile.ts";
import { canGo, foldersOf, innermostFirst, type Verdict } from "../core/install/can-go.ts";
import {
  editedSkills,
  installedSkills,
  occupiedLocationAgents,
  locationsOf,
  removeInstalledSkill,
  type InstalledSkill,
} from "../core/install/destination.ts";
import { displayPath } from "../core/install/link.ts";
import { resolveScope, type ScopeOptions } from "../core/install/scope.ts";
import { noteReferrers } from "../ui/deps.ts";
import { confirm, landAndClose } from "../ui/flow.ts";
import { countLine } from "../ui/recap.ts";
import type { CommandHelp } from "../ui/help.ts";
import { selectRecorded } from "../ui/pick.ts";
import { refuseUnsafeSkillsDirs } from "../ui/destination.ts";
import { intro, outro, noteInFrame } from "../ui/prompt.ts";
import { emptyScopeMessage, removeCommand, reportModified } from "../ui/status.ts";
import { joinText, safe, skillName } from "../ui/style.ts";

export const help: CommandHelp = {
  description:
    "Remove selected skills from disk and mark their lockfile entries disabled. A source such as owner/repo or a local path selects every skill from it. nik enable restores them without a new review.",
  examples: [
    "$ nik disable",
    "$ nik disable grilling",
    "$ nik disable owner/repo -y",
    "$ nik disable --all -g -y",
  ],
};

interface DisableOptions extends ScopeOptions {
  all?: boolean;
  yes?: boolean;
}

const whyNot = (verdict: Exclude<Verdict, { kind: "goes" }>): string => {
  if (verdict.kind === "holds-skill") {
    return `another skill lies in ${displayPath(verdict.inside)}, so disabling would delete it.`;
  }
  const source = verdict.outdated ? "the source has other content now" : "no other source";
  return `${source}, so disabling would delete the only copy.`;
};

export const run = async (args: string[], options: DisableOptions): Promise<void> => {
  const scope = resolveScope(options, noteInFrame) ?? "project";
  const loaded = await loadLock(scope);
  intro("nik disable");
  if (Object.keys(loaded.lock.skills).length === 0) {
    outro(await emptyScopeMessage(scope));
    return;
  }
  const skills = installedSkills(splitDisabled(loaded.lock).enabled);
  const locations = await locationsOf(skills, scope);
  const { names, asked } = await selectRecorded(args, {
    command: "disable",
    lock: loaded.lock,
    locations,
    offered: skills.map((skill) => skill.name),
    all: options.all,
  });
  if (names.length === 0) {
    outro(asked ? "Nothing selected." : "Nothing to disable.");
    return;
  }

  const agents = new Set(names.flatMap((name) => occupiedLocationAgents(locations.get(name)!)));
  await refuseUnsafeSkillsDirs(scope, agents);
  const verdictOn = async (skill: InstalledSkill): Promise<Verdict> =>
    canGo(skill, { scope, folders: await foldersOf(skill, scope) });
  const going: InstalledSkill[] = [];
  for (const skill of skills.filter(({ name }) => names.includes(name))) {
    if ((await verdictOn(skill)).kind === "goes") going.push(skill);
  }
  const edited = await editedSkills(going, scope, { strict: true });
  if (edited.size > 0) {
    reportModified([...edited], "Disabling discards those edits and cannot be undone.");
  }
  await noteReferrers(skills, names);

  const proceed = await confirm(safe`Disable ${joinText(names.map(skillName))} (${scope})?`, {
    yes: options.yes,
    command: "disable",
    initialValue: false,
  });
  if (!proceed) {
    outro("Nothing disabled.");
    return;
  }

  const items = await innermostFirst(names, (name) =>
    foldersOf({ name, ...loaded.lock.skills[name]! }, scope),
  );
  await landAndClose({
    items,
    name: (name) => name,
    apply: async (name) => {
      const location = locations.get(name)!;
      const entry = loaded.lock.skills[name]!;
      const verdict = await verdictOn({ name, ...entry });
      if (verdict.kind !== "goes") {
        throw new Error(
          `${whyNot(verdict)}\nRun \`${removeCommand(name, scope)}\` to stop tracking it and keep the files, or keep it enabled.`,
        );
      }
      await removeInstalledSkill(name, scope, location);
      recordLinkAgents(entry, occupiedLocationAgents(location));
      entry.disabled = true;
      return { success: "disabled" };
    },
    scope,
    lock: loaded,
    outro: ({ applied, failed }) =>
      countLine({ verb: "Disabled", scope, done: applied, others: { failed } }),
  });
};
