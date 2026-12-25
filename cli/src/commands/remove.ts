import { loadLock } from "../core/install/lockfile.ts";
import {
  foldersOf,
  innermostFirst,
  inspectAll,
  lookAgain,
  type Inspection,
  type Verdict,
} from "../core/install/can-go.ts";
import {
  installedSkills,
  occupiedLocationAgents,
  locationDisplayPath,
  locationsOf,
  removeInstalledSkill,
  type InstalledSkill,
} from "../core/install/destination.ts";
import { retireProofs } from "../core/install/install-record.ts";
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
import { askSelect, fail, intro, outro, noteInFrame, requireTTY } from "../ui/prompt.ts";
import { logInfo, logWarn } from "../ui/report.ts";
import { changedError, emptyScopeMessage, removeCommand, reportModified } from "../ui/status.ts";
import { joinText, safe, skillName, type Printable, type SafeText } from "../ui/style.ts";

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

interface OnlyCopy {
  name: string;
  folders: string[];
}

const warnOnlyCopies = (copies: OnlyCopy[], last: Printable): void => {
  const folders = copies.flatMap((copy) => copy.folders).map(displayPath);
  const who =
    copies.length === 1
      ? safe`${skillName(copies[0]!.name)} has`
      : safe`${plural(copies.length, "skill")} have`;
  const what =
    folders.length === 1 ? "This folder is the only copy" : "These folders are the only copies";
  logWarn(safe`${who} no other source. ${what}:\n${joinText(folders, "\n")}${last}`);
};

const removeQuestion = (names: string[], scope: Scope): SafeText =>
  safe`Remove ${joinText(names.map(skillName))} (${scope})?`;

const askOnlyCopies = (
  copies: OnlyCopy[],
  edited: string[],
  scope: Scope,
): Promise<"keep" | "delete" | "cancel"> => {
  const edits = safe`\nYou edited ${joinText(edited.map(skillName))} since install. Deleting the files loses the edits too.`;
  warnOnlyCopies(copies, edited.length > 0 ? edits : "");
  requireTTY(
    "nik remove needs confirmation",
    "Pass -y to keep these files, or -y --purge to delete them.",
  );
  return askSelect({
    message: removeQuestion(
      copies.map(({ name }) => name),
      scope,
    ),
    options: [
      {
        value: "keep",
        label: `Stop tracking ${copies.length === 1 ? "it" : "them"}, keep the files`,
      },
      { value: "delete", label: "Delete the files" },
      { value: "cancel", label: "Cancel" },
    ],
    initialValue: "keep",
  });
};

type Kept = Exclude<Verdict, { kind: "goes" }>;

const keptText = (kept: Kept): SafeText => {
  const where = joinText(kept.folders.map(displayPath));
  return kept.kind === "only-copy"
    ? where
    : safe`${where}, because another skill lies in ${displayPath(kept.inside)}`;
};

interface Decision {
  selected: string[];
  // Only copies that the user chose to delete, and to keep.
  purged: string[];
  spared: string[];
  // What the user was told. Nothing more than that is deleted.
  seen: Map<string, Inspection>;
}

// Asks once about the only copies, then once about the rest. Undefined when nothing may go.
const decide = async (
  skills: InstalledSkill[],
  selection: string[],
  scope: Scope,
  { yes, purge = false }: RemoveOptions,
): Promise<Decision | undefined> => {
  await noteReferrers(skills, selection);
  const chosen = skills.filter(({ name }) => selection.includes(name));
  const seen = await inspectAll(chosen, scope, purge ? selection : []);
  const decision: Decision = { selected: [], purged: purge ? selection : [], spared: [], seen };
  const lookAt = (name: string): Extract<Inspection, { verdict: Verdict }> | undefined => {
    const look = decision.seen.get(name)!;
    return "error" in look ? undefined : look;
  };
  const isEdited = (name: string): boolean => lookAt(name)?.edited === true;
  const copies = selection.flatMap((name) => {
    const look = lookAt(name);
    return look?.onlyCopy ? [{ name, folders: look.folders }] : [];
  });
  const sole = purge ? [] : copies.map(({ name }) => name);
  if (purge && copies.length > 0) {
    warnOnlyCopies(copies, safe`\n--purge deletes the files and cannot be undone.`);
  }
  if (sole.length > 0) {
    const answer = yes ? "keep" : await askOnlyCopies(copies, sole.filter(isEdited), scope);
    if (answer === "cancel") return undefined;
    decision[answer === "keep" ? "spared" : "purged"] = sole;
    decision.selected = sole;
    if (answer === "delete") {
      const next = await inspectAll(chosen, scope, sole);
      // The question named the edits of the first look, not the ones saved since.
      for (const name of sole) {
        const look = next.get(name)!;
        if ("edited" in look) look.edited = isEdited(name);
      }
      decision.seen = next;
    }
  }
  const rest = selection.filter((name) => !sole.includes(name));
  if (rest.length === 0) return decision;

  const discarded = rest.filter((name) => lookAt(name)?.verdict.kind === "goes" && isEdited(name));
  if (discarded.length > 0) {
    reportModified(discarded, "Removing discards those edits and cannot be undone.");
  }
  for (const name of yes || purge ? [] : rest) {
    const verdict = lookAt(name)?.verdict;
    if (verdict?.kind === "holds-skill") {
      logInfo(safe`${skillName(name)}: its files stay in ${keptText(verdict)}`);
    }
  }
  const proceed = await confirm(removeQuestion(rest, scope), {
    yes,
    command: "remove",
    initialValue: false,
  });
  if (proceed) return { ...decision, selected: selection };
  return sole.length > 0 ? decision : undefined;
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
  const decision = await decide(skills, selection, scope, options);
  if (decision === undefined) {
    outro("Nothing removed.");
    return;
  }

  const items = await innermostFirst(
    skills.filter(({ name }) => decision.selected.includes(name)),
    scope,
  );
  await landAndClose({
    items,
    name: ({ name }) => name,
    apply: async (skill) => {
      const { name } = skill;
      const location = locations.get(name)!;
      const purged = decision.purged.includes(name);
      const seen = decision.seen.get(name)!;
      const folders = await foldersOf(skill, scope);
      const verdict =
        decision.spared.includes(name) && folders.length > 0
          ? ({ kind: "only-copy", folders } as const)
          : await lookAgain(skill, scope, { seen, purged });
      if (verdict.kind === "changed") throw changedError(removeCommand(name, scope));
      if (verdict.kind === "holds-skill" && purged) {
        throw new Error(
          `not removed, because another skill lies in ${displayPath(verdict.inside)}.\nRun \`${removeCommand(name, scope)}\` to stop tracking it and keep the files.`,
        );
      }
      if (verdict.kind !== "goes") {
        await retireProofs(scope, name);
        delete loaded.lock.skills[name];
        return { success: safe`no longer tracked, files kept in ${keptText(verdict)}` };
      }
      // A disabled skill no longer owns its old path, which may now hold someone else's files.
      const released = skill.disabled === true;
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
        others: { failed, declined: selection.length - decision.selected.length },
      }),
  });
};
