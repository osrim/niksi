import prettyBytes from "pretty-bytes";
import { basename, dirname, relative } from "node:path";
import { readLock } from "../core/install/lockfile.ts";
import { plural } from "../core/plural.ts";
import {
  deleteCandidate,
  prunePlan,
  sourceKey,
  storeEntryPath,
  type PruneCandidate,
} from "../core/install/store.ts";
import { storeDir, type Scope } from "../core/paths.ts";
import { friendlySource } from "../core/source/coordinate.ts";
import { confirm, landAndClose } from "../ui/flow.ts";
import type { CommandHelp } from "../ui/help.ts";
import { intro, outro } from "../ui/prompt.ts";
import { logError } from "../ui/report.ts";
import { block, bold, dim, pad, safe, tildify, widthOf } from "../ui/style.ts";
import { log } from "../ui/log.ts";

export const help: CommandHelp = {
  description: [
    "Delete store entries that no lockfile records, and temporary directories from an interrupted download.",
    "Entries in the global lockfile and in the current project's lockfile stay, so `nik install` works without the network.",
    "`prune` never touches installed skills, links, copies, or lockfiles. It takes no scope flags because the store is one directory for every scope.",
  ].join(" "),
  examples: ["$ nik prune", "$ nik prune -y"],
};

interface PruneOptions {
  yes?: boolean;
}

const SCOPES: Scope[] = ["global", "project"];

interface Recorded {
  kept: Set<string>;
  sources: Map<string, string>;
}

const recordedEntries = async (): Promise<Recorded> => {
  const kept = new Set<string>();
  const sources = new Map<string, string>();
  for (const scope of SCOPES) {
    for (const [name, entry] of Object.entries((await readLock(scope)).skills)) {
      kept.add(storeEntryPath(entry.source, name, entry.integrity));
      sources.set(sourceKey(entry.source), friendlySource(entry.source));
    }
  }
  return { kept, sources };
};

// A GitHub owner holds no underscore, so the first one after the host ends it.
const GITHUB_KEY = /^github\.com_([A-Za-z0-9-]+)_(.+?)(?:\.git)?$/u;
const STORE_ID = /@([0-9a-f]{12})$/u;

const entries = (n: number): string => plural(n, "store entry", "store entries");

const sourceLabel = (dir: string, sources: Map<string, string>): string => {
  const key = relative(storeDir(), dir);
  if (key === "") return tildify(dir);
  const github = GITHUB_KEY.exec(key);
  return sources.get(key) ?? (github ? `${github[1]}/${github[2]}` : key);
};

const entryLabel = (path: string): string =>
  basename(path).replace(STORE_ID, (_, hex: string) => `@${hex.slice(0, 8)}`);

const printPlan = (plan: PruneCandidate[], sources: Map<string, string>): void => {
  const nameWidth = Math.max(...plan.map(({ path }) => widthOf(entryLabel(path))));
  for (const [dir, items] of Map.groupBy(plan, ({ path }) => dirname(path))) {
    log.message([
      bold(sourceLabel(dir, sources)),
      ...items.map(
        ({ path, bytes }) =>
          safe`  ${pad(entryLabel(path), nameWidth)}  ${dim(prettyBytes(bytes))}`,
      ),
    ]);
  }
};

const deleteAll = async (plan: PruneCandidate[], sources: Map<string, string>): Promise<void> => {
  let freed = 0;
  await landAndClose({
    items: plan,
    name: ({ path }) => entryLabel(path),
    apply: async (candidate) => {
      await deleteCandidate(candidate);
      freed += candidate.bytes;
      return { success: "removed" };
    },
    onError: ({ path }, e) =>
      logError(
        safe`${sourceLabel(dirname(path), sources)} ${entryLabel(path)}: ${block((e as Error).message)}`,
      ),
    scope: "global",
    lock: null,
    quiet: true,
    outro: ({ applied }) => `Pruned ${entries(applied)}, freed ${prettyBytes(freed)}.`,
  });
};

export const run = async (options: PruneOptions): Promise<void> => {
  const { kept, sources } = await recordedEntries();
  intro("nik prune");
  const plan = await prunePlan(kept);
  if (plan.length === 0) {
    outro("Nothing to prune.");
    return;
  }
  printPlan(plan, sources);
  const total = plan.reduce((sum, candidate) => sum + candidate.bytes, 0);

  const proceed = await confirm(`Delete ${entries(plan.length)} (${prettyBytes(total)})?`, {
    yes: options.yes,
    command: "prune",
    initialValue: false,
  });
  if (!proceed) {
    outro("Nothing pruned.");
    return;
  }
  await deleteAll(plan, sources);
};
