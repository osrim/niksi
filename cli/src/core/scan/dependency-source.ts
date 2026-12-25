import type { Severity } from "./index.ts";
import type { JudgedRule, Sighting } from "./judged-finding.ts";
import { isMap, keyIndex, readJson } from "./manifest.ts";
import { KINDS, type Explanation } from "./rule-list.ts";
import type { Command } from "./shell.ts";
import type { TextFile } from "./skill-text.ts";

const { source: SOURCE, unverified: UNVERIFIED } = KINDS["dependency-source"];

const PYPI_HOSTS = new Set(["pypi.org", "files.pythonhosted.org"]);
const NPM_HOSTS = new Set(["registry.npmjs.org"]);

const INDEX_VARIABLE =
  /(?<![\w$])(?:\$env:)?(PIP_INDEX_URL|PIP_EXTRA_INDEX_URL|UV_INDEX_URL|NPM_CONFIG_REGISTRY)[ \t]*=[ \t]*["']?([^\s"';&|]+)/giu;
const PINNED = /(?:[@#]|\/archive\/)[\da-f]{40}(?:\.(?:tar\.gz|tgz|zip))?(?:#|$)/iu;
const CURL_INSECURE = /^(?:--insecure|-[a-zA-Z]*k[a-zA-Z]*)$/u;
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

// `source` flags take a package source, such as a requirements file. `value` flags take a value
// that says nothing about the source.
type FlagKind = "index" | "trusted" | "links" | "source" | "value";

interface Ecosystem {
  hosts: Set<string>;
  flags: Map<string, FlagKind>;
  installs: RegExp;
  source: RegExp;
  configKey: RegExp;
}

// pip's general options that take a value, with their aliases, which may come before the
// subcommand.
const PIP_GLOBAL_VALUES = [
  "--python",
  "--log",
  "--log-file",
  "--local-log",
  "--keyring-provider",
  "--proxy",
  "--retries",
  "--timeout",
  "--default-timeout",
  "--exists-action",
  "--cert",
  "--client-cert",
  "--cache-dir",
  "--use-feature",
  "--use-deprecated",
  "--resume-retries",
];

const PIP: Ecosystem = {
  hosts: PYPI_HOSTS,
  flags: new Map([
    ["--index-url", "index"],
    ["-i", "index"],
    ["--extra-index-url", "index"],
    ["--trusted-host", "trusted"],
    ["--find-links", "links"],
    ["-f", "links"],
    ["--requirement", "source"],
    ["-r", "source"],
    ...PIP_GLOBAL_VALUES.map((flag) => [flag, "value"] as const),
  ]),
  installs: /^install$/u,
  source: /(?:^|@\s*)(?:git\+|https?:\/\/)/iu,
  configKey: /^[\w-]+\.(?:extra-)?index-url$/u,
};

const NPM: Ecosystem = {
  hosts: NPM_HOSTS,
  flags: new Map([
    ["--registry", "index"],
    ["--location", "value"],
    ["-L", "value"],
    ["--prefix", "value"],
    ["--workspace", "value"],
    ["-w", "value"],
  ]),
  installs: /^(?:install|i|add|ci)$/u,
  source: /^(?:git\+|git:\/\/|https?:\/\/|github:|gitlab:|bitbucket:)/iu,
  configKey: /^(?:(?:@[\w.-]+:)?registry|npmRegistryServer)$/u,
};

const indexSeverity = (value: string, hosts: Set<string>): Severity | undefined => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "warn";
  }
  if (url.protocol === "http:") return "critical";
  if (url.protocol !== "https:") return "warn";
  return hosts.has(url.hostname.toLowerCase()) ? undefined : "critical";
};

const sourceSeverity = (value: string): Severity => (PINNED.test(value) ? "info" : "warn");

interface Option {
  kind: FlagKind;
  value: string;
}

const optionSeverity = (
  { kind, value }: Option,
  { hosts, source }: Ecosystem,
): Severity | undefined => {
  if (kind === "index") return indexSeverity(value, hosts);
  if (kind === "source") return source.test(value) ? sourceSeverity(value) : undefined;
  return kind === "value" ? undefined : "warn";
};

const flagOf = (
  arg: string,
  flags: Map<string, FlagKind>,
): [FlagKind, string | undefined] | undefined => {
  const eq = arg.indexOf("=");
  if (arg.startsWith("--") && eq !== -1) {
    const kind = flags.get(arg.slice(0, eq));
    return kind && [kind, arg.slice(eq + 1)];
  }
  const kind = flags.get(arg);
  if (kind) return [kind, undefined];
  const short = !arg.startsWith("--") && arg.length > 2 ? flags.get(arg.slice(0, 2)) : undefined;
  return short && [short, arg.slice(2)];
};

const readOptions = (
  args: string[],
  flags: Map<string, FlagKind>,
): { options: Option[]; operands: string[] } => {
  const options: Option[] = [];
  const operands: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const flag = flagOf(arg, flags);
    if (!flag) {
      if (!arg.startsWith("-")) operands.push(arg);
      continue;
    }
    const value = flag[1] ?? args[++i];
    if (value !== undefined) options.push({ kind: flag[0], value });
  }
  return { options, operands };
};

type Judged = [Severity | undefined, Explanation];

// `npm config set registry URL`, `npm set registry=URL`, and `pip config set global.index-url URL`.
const configSeverity = (operands: string[], { hosts, configKey }: Ecosystem): Judged[] => {
  const set = operands.indexOf("set");
  if (set === -1 || (set > 0 && operands[set - 1] !== "config")) return [];
  const [first = "", second] = operands.slice(set + 1);
  const eq = first.indexOf("=");
  const [key, value] = eq === -1 ? [first, second] : [first.slice(0, eq), first.slice(eq + 1)];
  const severity = configKey.test(key) && value !== undefined && indexSeverity(value, hosts);
  return severity ? [[severity, SOURCE]] : [];
};

const packageSeverities = (ecosystem: Ecosystem, args: string[]): Judged[] => {
  const { options, operands } = readOptions(args, ecosystem.flags);
  const [subcommand = "", ...packages] = operands;
  if (!ecosystem.installs.test(subcommand)) return configSeverity(operands, ecosystem);
  return [
    ...options.map((option): Judged => [
      optionSeverity(option, ecosystem),
      option.kind === "trusted" ? UNVERIFIED : SOURCE,
    ]),
    ...packages
      .filter((arg) => ecosystem.source.test(arg))
      .map((arg): Judged => [sourceSeverity(arg), SOURCE]),
  ];
};

const commandName = (word: string): string => word.replace(/^.*[\\/]/u, "").toLowerCase();

const PIP_COMMAND = /^pip[\d.]*$/u;

const ecosystemOf = ([command = "", ...args]: string[]): [Ecosystem, string[]] | undefined => {
  const name = commandName(command);
  if (PIP_COMMAND.test(name) || name === "pipx") return [PIP, args];
  if (/^(?:npm|pnpm|yarn|bun)$/u.test(name)) return [NPM, args];
  if (/^(?:python[\d.]*|py)$/u.test(name) && args[0] === "-m" && PIP_COMMAND.test(args[1] ?? "")) {
    return [PIP, args.slice(2)];
  }
  return name === "uv" && args[0] === "pip" ? [PIP, args.slice(1)] : undefined;
};

const insecure = (words: string[]): boolean => {
  const [command = "", ...args] = words;
  const name = commandName(command);
  if (name === "curl") return args.some((arg) => CURL_INSECURE.test(arg));
  return name === "wget" && args.includes("--no-check-certificate");
};

const commandSeverities = (words: string[]): Judged[] => {
  const ecosystem = ecosystemOf(words);
  if (ecosystem) return packageSeverities(...ecosystem);
  return insecure(words) ? [["warn", UNVERIFIED]] : [];
};

interface Found {
  severity: Severity | undefined;
  explanation: Explanation;
  // Where in the scanned text the match starts.
  index: number;
}

const variables = (command: Command): Found[] =>
  Array.from(
    command.text.matchAll(INDEX_VARIABLE),
    ({ 1: variable = "", 2: value = "", index }) => ({
      severity: indexSeverity(
        value,
        variable.toUpperCase() === "NPM_CONFIG_REGISTRY" ? NPM_HOSTS : PYPI_HOSTS,
      ),
      explanation: SOURCE,
      index: command.index + index,
    }),
  );

const commandMatches = (command: Command): Found[] => [
  ...commandSeverities(command.words).map(([severity, explanation]) => ({
    severity,
    explanation,
    index: command.starts[0] ?? command.index,
  })),
  ...variables(command),
];

const statementSightings = ({ statements }: TextFile): Sighting[] =>
  statements.flatMap((statement) =>
    statement.commands.flatMap(commandMatches).flatMap(({ severity, index, explanation }) =>
      severity === undefined
        ? []
        : [
            {
              severity,
              explanation,
              index,
              command: statement.index,
              statement,
              quote: { text: statement.text, at: index - statement.index },
            },
          ],
    ),
  );

const manifestSightings = (text: string): Sighting[] => {
  const manifest = readJson(text);
  if (manifest instanceof Error) return [];
  return DEPENDENCY_FIELDS.flatMap((field) => {
    const dependencies = manifest[field];
    if (!isMap(dependencies)) return [];
    const from = Math.max(keyIndex(text, field), 0);
    return Object.entries(dependencies).flatMap(([dependency, value]) => {
      if (typeof value !== "string" || !NPM.source.test(value)) return [];
      // A key written with escapes is not found, so its field stands in for it.
      const at = keyIndex(text, dependency, from);
      const index = at === -1 ? from : at;
      return [
        {
          severity: sourceSeverity(value),
          explanation: SOURCE,
          index,
          command: index,
          quote: { text: `${field} ${dependency}: ${value}`, at: 0 },
        },
      ];
    });
  });
};

export const dependencySource: JudgedRule = {
  comments: "lowered",
  counts: "matches",
  sightings: (file) => [
    ...statementSightings(file),
    ...(file.name === "package.json" ? manifestSightings(file.text) : []),
  ],
};
