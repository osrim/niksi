import { loadLock } from "../core/install/lockfile.ts";
import {
  editedSkills,
  installedSkills,
  occupiedLocationAgents,
  locationDisplayPath,
  locationsOf,
  onlyCopies,
  removeInstalledSkill,
  type InstalledSkill,
} from "../core/install/destination.ts";
import { endProofs } from "../core/install/install-record.ts";
import { displayPath } from "../core/install/link.ts";
import { resolveScope, type ScopeOptions } from "../core/install/scope.ts";
import type { Scope } from "../core/paths.ts";
import { plural } from "../core/plural.ts";
import { noteReferrers } from "../ui/deps.ts";
import { confirm, landAndClose } from "../ui/flow.ts";
import { countLine } from "../ui/recap.ts";
import type { CommandHelp } from "../ui/help.ts";
import { pickRecorded } from "../ui/pick.ts";
import { refuseUnsafeSkillsDirs } from "../ui/destination.ts";
import { askSelect, intro, outro, noteInFrame, requireTTY } from "../ui/prompt.ts";
import { logWarn } from "../ui/report.ts";
import { emptyScopeMessage, reportModified } from "../ui/status.ts";
import { joinText, safe, skillName, type SafeText } from "../ui/style.ts";
import { refuseUnknownSkills } from "../ui/unknown-skills.ts";

export const help: CommandHelp = {
  description:
    "Remove selected lockfile entries and managed links or copies. A skill that has no other source keeps its files, unless you pass --purge.",
  examples: [
    "$ nik remove",
    "$ nik rm grilling",
    "$ nik remove --all -y",
    "$ nik rm -g grilling",
    "$ nik remove my-notes --purge",
  ],
};

interface RemoveOptions extends ScopeOptions {
  all?: boolean;
  yes?: boolean;
  purge?: boolean;
}

type OnlyCopies = Map<string, string[]>;

const findOnlyCopies = async (skills: InstalledSkill[], scope: Scope): Promise<OnlyCopies> => {
  const found: OnlyCopies = new Map();
  for (const skill of skills) {
    const folders = await onlyCopies(skill, scope);
    if (folders.length > 0) found.set(skill.name, folders);
  }
  return found;
};

const warnOnlyCopies = (copies: OnlyCopies, purge: boolean): void => {
  const names = [...copies.keys()];
  const folders = [...copies.values()].flat().map(displayPath);
  const who =
    names.length === 1
      ? safe`${skillName(names[0]!)} has`
      : safe`${plural(names.length, "skill")} have`;
  const what =
    folders.length === 1 ? "This folder is the only copy" : "These folders are the only copies";
  const last = purge ? safe`\n--purge deletes the files and cannot be undone.` : "";
  logWarn(safe`${who} no other source. ${what}:\n${joinText(folders, "\n")}${last}`);
};

const removeQuestion = (names: string[], scope: Scope): SafeText =>
  safe`Remove ${joinText(names.map(skillName))} (${scope})?`;

const askOnlyCopies = (copies: OnlyCopies, scope: Scope): Promise<"keep" | "delete" | "cancel"> => {
  warnOnlyCopies(copies, false);
  requireTTY(
    "nik remove needs confirmation",
    "Pass -y to keep these files, or -y --purge to delete them.",
  );
  return askSelect({
    message: removeQuestion([...copies.keys()], scope),
    options: [
      {
        value: "keep",
        label: `Stop tracking ${copies.size === 1 ? "it" : "them"}, keep the files`,
      },
      { value: "delete", label: "Delete the files" },
      { value: "cancel", label: "Cancel" },
    ],
    initialValue: "keep",
  });
};

interface Plan {
  items: string[];
  // Skills that lose only their entry, with the folders that stay.
  kept: OnlyCopies;
  // Skills whose files may go even when nothing can restore them.
  purged: string[];
}

const decide = async (
  skills: InstalledSkill[],
  selection: string[],
  scope: Scope,
  { yes, purge = false }: RemoveOptions,
): Promise<Plan> => {
  const selected = skills.filter((skill) => selection.includes(skill.name));
  const copies = await findOnlyCopies(selected, scope);
  const sole = [...copies.keys()];
  const plan: Plan = { items: [], kept: new Map(), purged: purge ? selection : [] };
  const rest = purge ? selection : selection.filter((name) => !copies.has(name));
  if (sole.length > 0 && purge) warnOnlyCopies(copies, true);
  else if (sole.length > 0) {
    if (!yes) {
      await noteReferrers(
        skills.filter((skill) => !rest.includes(skill.name)),
        sole,
      );
    }
    const answer = yes ? "keep" : await askOnlyCopies(copies, scope);
    if (answer === "cancel") return plan;
    if (answer === "keep") plan.kept = copies;
    else plan.purged = sole;
    plan.items = sole;
  }
  if (rest.length === 0) return plan;

  const edited = await editedSkills(
    selected.filter((skill) => !copies.has(skill.name)),
    scope,
  );
  if (edited.size > 0) {
    reportModified([...edited], "Removing discards those edits and cannot be undone.");
  }
  const staying = skills.filter(({ name }) => purge || !plan.purged.includes(name));
  await noteReferrers(staying, rest);
  const proceed = await confirm(removeQuestion(rest, scope), {
    yes,
    command: "remove",
    initialValue: false,
  });
  return proceed ? { ...plan, items: selection } : plan;
};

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

  await refuseUnknownSkills({
    command: "remove",
    scope,
    lock: loaded.lock,
    typed: names.filter((name) => !installed.includes(name)),
    installed,
  });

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
  const plan = await decide(skills, selection, scope, options);
  if (plan.items.length === 0) {
    outro("Nothing removed.");
    return;
  }

  await landAndClose({
    items: plan.items,
    name: (name) => name,
    apply: async (name) => {
      const location = locations.get(name)!;
      const entry = loaded.lock.skills[name]!;
      // Looks again, because removing one skill can delete the source of the next.
      const folders =
        plan.kept.get(name) ??
        (plan.purged.includes(name) ? [] : await onlyCopies({ name, ...entry }, scope));
      if (folders.length > 0) {
        await endProofs(scope, name);
        delete loaded.lock.skills[name];
        return {
          success: safe`no longer tracked, files kept in ${joinText(folders.map(displayPath))}`,
        };
      }
      // A disabled skill no longer owns its old path, which may now hold someone else's files.
      const released = entry.disabled === true;
      if (!released) await removeInstalledSkill(name, scope, location);
      delete loaded.lock.skills[name];
      const from = released ? "niksi-lock.json" : locationDisplayPath(name, location);
      return { success: from ? `removed from ${from}` : "removed" };
    },
    scope,
    lock: loaded,
    outro: ({ applied, failed }) =>
      countLine({
        verb: "Removed",
        scope,
        done: applied,
        others: { failed, declined: selection.length - plan.items.length },
      }),
  });
};
