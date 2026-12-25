import { nikCommand } from "../core/shell-word.ts";
import { loadLock, recordLinkAgents, splitDisabled } from "../core/install/lockfile.ts";
import { innermostFirst, inspectAll, lookAgain, type Verdict } from "../core/install/can-go.ts";
import {
  installedSkills,
  occupiedLocationAgents,
  locationsOf,
  removeInstalledSkill,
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
import { changedError, emptyScopeMessage, removeCommand, reportModified } from "../ui/status.ts";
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
  return "no other source, so disabling would delete the only copy.";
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
  const chosen = skills.filter(({ name }) => names.includes(name));
  const seen = await inspectAll(chosen, scope, []);
  const edited = [...seen].flatMap(([name, look]) =>
    "verdict" in look && look.verdict.kind === "goes" && look.edited ? [name] : [],
  );
  if (edited.length > 0) {
    reportModified(edited, "Disabling discards those edits and cannot be undone.");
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

  await landAndClose({
    items: await innermostFirst(chosen, scope),
    name: ({ name }) => name,
    apply: async (skill) => {
      const { name } = skill;
      const location = locations.get(name)!;
      const entry = loaded.lock.skills[name]!;
      const verdict = await lookAgain(skill, scope, { seen: seen.get(name)! });
      if (verdict.kind === "changed") {
        const flag = scope === "global" ? "-g" : "-p";
        throw changedError(nikCommand("disable", [name], [flag]));
      }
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
