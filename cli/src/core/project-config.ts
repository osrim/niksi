import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { projectRoot, type Scope } from "./paths.ts";
import { usageError } from "./usage.ts";

export const PROJECT_CONFIG_NAME = "niksi.json";

const CONFIG_REMEDY =
  "See https://github.com/osrim/niksi/blob/main/docs/configuration.md#project-configuration for the niksi.json format.";

const configError = (message: string): Error => usageError(message, CONFIG_REMEDY);

const GITHUB_ORG = /^[A-Za-z\d](?:[A-Za-z\d-]*[A-Za-z\d])?$/u;

const GITHUB_ERROR = "must list organization names, such as osrim";
const GIT_ERROR = "must list repository URLs, such as https://git.example.com/team/skills";
const DAYS_ERROR = "must be a whole number of days, 0 or more";
const OBJECT_ERROR = "must be an object";
const BOOLEAN_ERROR = "must be true or false";

const SourcesSchema = z.strictObject(
  {
    github: z
      .array(z.string({ error: GITHUB_ERROR }).regex(GITHUB_ORG, { error: GITHUB_ERROR }), {
        error: GITHUB_ERROR,
      })
      .optional(),
    git: z
      .array(z.string({ error: GIT_ERROR }).min(1, { error: GIT_ERROR }), { error: GIT_ERROR })
      .optional(),
  },
  { error: OBJECT_ERROR },
);

const ProjectConfigSchema = z.strictObject(
  {
    minimumReleaseAge: z
      .number({ error: DAYS_ERROR })
      .int({ error: DAYS_ERROR })
      .nonnegative({ error: DAYS_ERROR })
      .optional(),
    policy: z
      .strictObject(
        {
          sources: SourcesSchema.optional(),
          denyWarn: z.boolean({ error: BOOLEAN_ERROR }).optional(),
        },
        { error: OBJECT_ERROR },
      )
      .optional(),
  },
  { error: "must be a JSON object" },
);

export type ProjectConfig = z.output<typeof ProjectConfigSchema>;
export type ProjectPolicy = NonNullable<ProjectConfig["policy"]>;

const keyPath = (path: PropertyKey[]): string =>
  path.filter((segment) => typeof segment === "string").join(".");

const parseError = (file: string, error: z.ZodError): Error => {
  const issue = error.issues[0]!;
  if (issue.code === "unrecognized_keys") {
    return configError(`${file}: unknown key ${keyPath([...issue.path, issue.keys[0]!])}`);
  }
  const key = keyPath(issue.path);
  return configError(`${file}: ${key === "" ? "" : `${key} `}${issue.message}`);
};

export const parseProjectConfig = (text: string, file: string): ProjectConfig => {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw configError(`${file}: ${(e as Error).message}`);
  }
  const parsed = ProjectConfigSchema.safeParse(raw);
  if (!parsed.success) throw parseError(file, parsed.error);
  return parsed.data;
};

export const readProjectConfig = async (scope: Scope): Promise<ProjectConfig> => {
  if (scope === "global") return {};
  const file = join(projectRoot(), PROJECT_CONFIG_NAME);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw configError(`${file}: ${(e as Error).message}`);
  }
  return parseProjectConfig(text, file);
};
