import type { AgentId } from "./install/agents.ts";
import type { Scope } from "./paths.ts";
import { shellWord } from "./shell-word.ts";

export interface AddDestination {
  scope: Scope;
  agents?: AgentId[];
  copy?: boolean;
  copyPath?: string | undefined;
}

export const addFlags = ({ scope, agents = [], copy = false, copyPath }: AddDestination): string =>
  [
    copy ? "--copy" : "",
    copyPath === undefined ? "" : `--path ${shellWord(copyPath)}`,
    agents.length > 0 ? `--agent ${agents.join(",")}` : "",
    scope === "global" ? "-g" : "-p",
  ]
    .filter(Boolean)
    .join(" ");
