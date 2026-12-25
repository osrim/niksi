import { readFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import writeFileAtomic from "write-file-atomic";
import { parseAgentFlag, type AgentId } from "./install/agents.ts";
import { configDir, type Scope } from "./paths.ts";

export interface Config {
  scope?: Scope;
  agents?: AgentId[];
  addHintShown?: true;
}

export const configPath = (): string => join(configDir(), "config.json");

export const parseConfig = (text: string): Config => {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof raw !== "object" || raw === null) return {};
  const { scope, agents, addHintShown } = raw as Record<string, unknown>;
  const config: Config = {};
  if (scope === "global" || scope === "project") config.scope = scope;
  if (Array.isArray(agents)) {
    try {
      const ids = parseAgentFlag(agents.filter((item) => typeof item === "string"));
      if (ids) config.agents = ids;
    } catch {}
  }
  if (addHintShown === true) config.addHintShown = true;
  return config;
};

export const readConfig = async (): Promise<Config> => {
  try {
    return parseConfig(await readFile(configPath(), "utf8"));
  } catch {
    return {};
  }
};

const writeConfig = async (config: object): Promise<void> => {
  const file = configPath();
  await mkdir(dirname(file), { recursive: true });
  await writeFileAtomic(file, `${JSON.stringify(config, null, 2)}\n`);
};

export const remember = async (patch: Config): Promise<void> => {
  try {
    await writeConfig({ ...(await readConfig()), ...patch });
  } catch {
    return;
  }
};

const readConfigText = async (): Promise<string> => {
  try {
    return await readFile(configPath(), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return "{}";
    throw e;
  }
};

// True once per machine, and only when the note is saved, so the hint never repeats. A note is no
// reason to replace a file that does not parse, or to drop a key this version does not know.
export const claimAddHint = async (): Promise<boolean> => {
  try {
    const raw: unknown = JSON.parse(await readConfigText());
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
    if ("addHintShown" in raw && raw.addHintShown === true) return false;
    await writeConfig({ ...raw, addHintShown: true });
    return true;
  } catch {
    return false;
  }
};
