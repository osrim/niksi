import { userHome, type Scope } from "../paths.ts";
import { usageError } from "../usage.ts";

const isHomeCwd = (): boolean => process.cwd() === userHome();

const HOME_SCOPE_NOTE = "Home directory. Using global scope.";

export interface ScopeOptions {
  global?: boolean;
  project?: boolean;
}

export const checkScopeFlags = (options: ScopeOptions): void => {
  if (options.global && options.project) throw usageError("Pass either -g or -p, not both.");
};

export const resolveScope = (
  options: ScopeOptions,
  notify: (message: string) => void,
): Scope | null => {
  checkScopeFlags(options);
  if (options.global) return "global";
  if (options.project) return "project";
  if (isHomeCwd()) {
    notify(HOME_SCOPE_NOTE);
    return "global";
  }
  return null;
};

// From the home directory, a command without -p acts on the global scope.
export const scopeFlag = (scope: Scope): string => {
  if (scope === "global") return " -g";
  return isHomeCwd() ? " -p" : "";
};

export const otherScope = (scope: Scope): Scope => (scope === "global" ? "project" : "global");
