import { loadLock } from "../core/install/lockfile.ts";
import {
  installedSkills,
  occupiedLocationAgents,
  locationDisplayPath,
  locationsOf,
  modifiedSkills,
  removeInstalledSkill,
} from "../core/install/destination.ts";
import { resolveScope, type ScopeOptions } from "../core/install/scope.ts";
import { warnReferrers } from "../ui/deps.ts";
import { confirm, land } from "../ui/flow.ts";
import { countLine } from "../ui/recap.ts";
import type { CommandHelp } from "../ui/help.ts";
import { pickRecorded } from "../ui/pick.ts";
import { refuseUnsafeSkillsDirs } from "../ui/destination.ts";
import { fail, intro, outro } from "../ui/prompt.ts";
import { logWarn } from "../ui/report.ts";
import { emptyScopeMessage, reportModified } from "../ui/status.ts";
import { skillName } from "../ui/style.ts";

export const help: CommandHelp = {
  description: "Remove selected lockfile entries and managed links or copies.",
  examples: ["$ nik remove", "$ nik rm grilling", "$ nik remove --all -y", "$ nik rm -g grilling"],
};

interface RemoveOptions extends ScopeOptions {
  all?: boolean;
  yes?: boolean;
}

export const run = async (names: string[], options: RemoveOptions): Promise<void> => {
  intro("nik remove");
  const scope = resolveScope(options, logWarn) ?? "project";

  const loaded = await loadLock(scope);
  const installed = Object.keys(loaded.lock.skills).toSorted();
  if (installed.length === 0) {
    outro(await emptyScopeMessage(scope));
    return;
  }
  const skills = installedSkills(loaded.lock);
  const locations = await locationsOf(skills, scope);

  const unknown = names.filter((name) => !installed.includes(name));
  if (unknown.length > 0) {
    fail(`Not installed: ${unknown.join(", ")}\nInstalled: ${installed.map(skillName).join(", ")}`);
  }

  let selection = names;
  if (selection.length === 0 && options.all) selection = installed;
  if (selection.length === 0) {
    selection = await pickRecorded({
      command: "remove",
      names: installed,
      lock: loaded.lock,
      locations,
    });
  }
  if (selection.length === 0) {
    outro("Nothing selected.");
    return;
  }
  const agents = new Set(selection.flatMap((name) => occupiedLocationAgents(locations.get(name)!)));
  await refuseUnsafeSkillsDirs(scope, agents);
  const modified = await modifiedSkills(
    skills.filter((skill) => selection.includes(skill.name)),
    scope,
  );
  if (modified.size > 0) {
    reportModified([...modified], "Removing discards those edits and cannot be undone.");
  }
  await warnReferrers(skills, selection);

  const proceed = await confirm(`Remove ${selection.map(skillName).join(", ")} (${scope})?`, {
    yes: options.yes,
    command: "remove",
    initialValue: false,
  });
  if (!proceed) {
    outro("Nothing selected.");
    return;
  }

  await land({
    items: selection,
    name: (name) => name,
    apply: async (name) => {
      const location = locations.get(name)!;
      await removeInstalledSkill(name, scope, location);
      delete loaded.lock.skills[name];
      const from = locationDisplayPath(name, location);
      return { success: from ? `removed from ${from}` : "removed" };
    },
    scope,
    lock: loaded,
    outro: ({ applied, failed }) =>
      countLine({ verb: "Removed", scope, done: applied, others: { failed } }),
  });
};
