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
import { noteReferrers } from "../ui/deps.ts";
import { confirm, landAndClose } from "../ui/flow.ts";
import { countLine } from "../ui/recap.ts";
import type { CommandHelp } from "../ui/help.ts";
import { pickRecorded } from "../ui/pick.ts";
import { refuseUnsafeSkillsDirs } from "../ui/destination.ts";
import { fail, intro, outro, noteInFrame } from "../ui/prompt.ts";
import { emptyScopeMessage, reportModified } from "../ui/status.ts";
import { joinText, safe, skillName } from "../ui/style.ts";

export const help: CommandHelp = {
  description: "Remove selected lockfile entries and managed links or copies.",
  examples: ["$ nik remove", "$ nik rm grilling", "$ nik remove --all -y", "$ nik rm -g grilling"],
};

interface RemoveOptions extends ScopeOptions {
  all?: boolean;
  yes?: boolean;
}

export const run = async (args: string[], options: RemoveOptions): Promise<void> => {
  const scope = resolveScope(options, noteInFrame) ?? "project";
  const loaded = await loadLock(scope);
  intro("nik remove");
  const installed = Object.keys(loaded.lock.skills).toSorted();
  if (installed.length === 0) {
    outro(await emptyScopeMessage(scope));
    return;
  }
  const skills = installedSkills(loaded.lock);
  const locations = await locationsOf(skills, scope);
  const names = [...new Set(args)];

  const unknown = names.filter((name) => !installed.includes(name));
  if (unknown.length > 0) {
    fail(
      safe`Not installed: ${unknown.join(", ")}\nInstalled: ${joinText(installed.map(skillName))}`,
    );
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
  await noteReferrers(skills, selection);

  const proceed = await confirm(safe`Remove ${joinText(selection.map(skillName))} (${scope})?`, {
    yes: options.yes,
    command: "remove",
    initialValue: false,
  });
  if (!proceed) {
    outro("Nothing removed.");
    return;
  }

  await landAndClose({
    items: selection,
    name: (name) => name,
    apply: async (name) => {
      const location = locations.get(name)!;
      // A disabled skill no longer owns its old path, which may now hold someone else's files.
      const released = loaded.lock.skills[name]!.disabled === true;
      if (!released) await removeInstalledSkill(name, scope, location);
      delete loaded.lock.skills[name];
      const from = released ? "niksi-lock.json" : locationDisplayPath(name, location);
      return { success: from ? `removed from ${from}` : "removed" };
    },
    scope,
    lock: loaded,
    outro: ({ applied, failed }) =>
      countLine({ verb: "Removed", scope, done: applied, others: { failed } }),
  });
};
