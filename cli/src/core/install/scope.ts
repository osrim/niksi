import { userHome, type Scope } from "../paths.ts";
import { usageError } from "../usage.ts";

const isHomeCwd = (): boolean => process.cwd() === userHome();

const HOME_SCOPE_WARNING = "Home directory. Using global scope.";

export interface ScopeOptions {
  global?: boolean;
  project?: boolean;
}

export const checkScopeFlags = (options: ScopeOptions): void => {
  if (options.global && options.project) throw usageError("Pass either -g or -p, not both.");
};

export const resolveScope = (
  options: ScopeOptions,
  warn: (message: string) => void,
): Scope | null => {
  checkScopeFlags(options);
  if (options.global) return "global";
  if (options.project) return "project";
  if (isHomeCwd()) {
    warn(HOME_SCOPE_WARNING);
    return "global";
  }
  return null;
};

export const scopeFlag = (scope: Scope): string => (scope === "global" ? " -g" : "");

export const otherScope = (scope: Scope): Scope => (scope === "global" ? "project" : "global");
