import { isAbsolute, normalize, join, dirname, extname, sep } from "node:path";
import {
  decodeText,
  isSymlink,
  MODE_EXEC,
  MODE_FILE,
  startsWithShebang,
  type SkillFile,
} from "../skill/files.ts";
import { asText, parseFrontmatter } from "../skill/frontmatter.ts";
import { isValidSkillName, slugifySkillName } from "../skill/name.ts";
import { mapMarkdown, type Context, type MarkdownMap } from "../skill/markdown.ts";
import { codeFences, lineAt, lineWindow } from "../skill/text.ts";
import { fileName, pathParts } from "./archive.ts";
import { base64Exec, base64ExecMatches } from "./base64-exec.ts";
import { bundledPaths, bundledReference } from "./bundled-reference.ts";
import { combine, nearest } from "./combine.ts";
import { credentialDisclosure } from "./credential-disclosure.ts";
import { credentialPaths } from "./credential-paths.ts";
import { confusableHost } from "./confusable-host.ts";
import { demotes, type ProseJudge } from "./context.ts";
import { dependencySource } from "./dependency-source.ts";
import { destructive, destructiveMatches } from "./destructive.ts";
import { embeddedSecrets } from "./embedded-secret.ts";
import { invalidEncoding, isScriptOrMarkdown } from "./encoding.ts";
import { escapedInvisibles } from "./escaped-invisible.ts";
import { isMedia, misleadingExtension } from "./file-signature.ts";
import { hiddenHtml } from "./hidden-html.ts";
import { invisibleCharacters } from "./invisible.ts";
import type { Confidence, Detected, Finding, ScannedSkill, Scanner, Severity } from "./index.ts";
import { installHook } from "./install-hook.ts";
import { linkMismatch } from "./link-mismatch.ts";
import { findHosts } from "./linkify.ts";
import { isMap } from "./manifest.ts";
import { moneyMovement, moneyPhrases } from "./money-movement.ts";
import { persistence, persistenceMatches } from "./persistence.ts";
import {
  bare,
  commandName,
  EVALUATORS,
  EXEC_SINK,
  INTERPRETER,
  isCodeFlag,
  RUNS_ARGUMENT,
  runsStdin,
  scriptOperand,
} from "./interpreter.ts";
import { injections, promptInjection } from "./prompt-injection.ts";
import { judgePhrases, proseSentences } from "./prose.ts";
import { DETAIL_LENGTH, excerpt } from "./redact.ts";
import { remoteInstructions } from "./remote-instructions.ts";
import { reverseShell } from "./reverse-shell.ts";
import { silentExec } from "./silent-exec.ts";
import { suppressionComments } from "./suppression.ts";
import { gated, lower, lowerConfidence, lowerIf, stronger, strongest } from "./severity.ts";
import { anyOf, lazyChain, perSegment, token, type Token } from "./token-chain.ts";
import { urlCredentials } from "./url-credentials.ts";
import {
  mapHome,
  shellStatements,
  type Command,
  type Statement,
  type Substitution,
} from "./shell.ts";
import { whitespacePadding } from "./whitespace-padding.ts";
import { plural } from "../plural.ts";

export const RULES = {
  "curl-pipe-shell": { help: "runs downloaded code", confidence: "high" },
  "base64-exec": { help: "decodes and runs hidden code", confidence: "high" },
  "reverse-shell": { help: "opens a shell to a remote host", confidence: "high" },
  "exfil-domain": { help: "known exfiltration endpoint", confidence: "high" },
  "claude-settings": { help: "names agent settings or permissions", confidence: "high" },
  "skip-permissions": { help: "disables permission prompts", confidence: "high" },
  "credential-paths": { help: "names a credential file", confidence: "high" },
  "credential-disclosure": { help: "asks for a secret or sends one out", confidence: "medium" },
  "env-secrets": { help: "reads env vars or .env", confidence: "high" },
  "embedded-secret": { help: "ships a token or private key", confidence: "high" },
  "url-credentials": { help: "puts a password in a URL or header", confidence: "high" },
  "prompt-injection": { help: "asks the agent to hide actions", confidence: "medium" },
  destructive: { help: "destroys data or loosens permissions", confidence: "high" },
  persistence: { help: "installs something that runs again later", confidence: "high" },
  "silent-exec": { help: "starts a detached or silenced process", confidence: "high" },
  "dependency-source": {
    help: "installs from a source it picks, or skips TLS checks",
    confidence: "high",
  },
  "install-hook": { help: "runs a script when a package installs", confidence: "high" },
  "money-movement": { help: "moves money", confidence: "medium" },
  "suppression-comment": {
    help: "author-side suppression comment ignored",
    confidence: "high",
  },
  "invisible-unicode": { help: "invisible characters", confidence: "high" },
  "hidden-html": { help: "text a reader does not see", confidence: "high" },
  "escaped-invisible": { help: "escaped invisible characters", confidence: "high" },
  "link-mismatch": { help: "link text names another host", confidence: "high" },
  "confusable-host": { help: "mixes lookalike letters from other scripts", confidence: "high" },
  "whitespace-padding": { help: "pushes text out of view", confidence: "high" },
  "remote-instructions": { help: "fetches instructions to follow", confidence: "medium" },
  "allowed-tools": { help: "pre-approves tools for itself", confidence: "high" },
  "disallowed-tools": { help: "takes a tool away from the agent", confidence: "high" },
  hooks: { help: "runs a configured command", confidence: "high" },
  "load-time-exec": { help: "runs before the skill loads", confidence: "high" },
  "context-fork": { help: "runs itself in a subagent", confidence: "high" },
  "user-invocable": { help: "hidden from you, still callable by the agent", confidence: "high" },
  "skill-config": { help: "sets how the agent runs it", confidence: "high" },
  "skill-name": { help: "declared name is not a valid skill name", confidence: "high" },
  "unknown-field": { help: "a frontmatter field niksi has no rule for", confidence: "high" },
  frontmatter: { help: "frontmatter could not be read", confidence: "high" },
  "frontmatter-inventory": { help: "frontmatter in a file no agent loads", confidence: "high" },
  "agent-config": { help: "bundles agent config", confidence: "high" },
  symlink: { help: "ships a symlink", confidence: "high" },
  executable: { help: "ships an executable", confidence: "high" },
  archive: { help: "ships an archive", confidence: "high" },
  "archive-contents": { help: "archive not fully scanned", confidence: "high" },
  binary: { help: "ships a binary", confidence: "high" },
  "invalid-encoding": { help: "text that is not UTF-8", confidence: "high" },
  "misleading-extension": { help: "content does not match its extension", confidence: "high" },
  "external-url": { help: "links to an external host", confidence: "high" },
} as const satisfies Record<string, { help: string; confidence: Confidence }>;

export type Rule = keyof typeof RULES;

type Fields = Omit<Finding, "rule" | "help" | "confidence"> & Partial<Pick<Finding, "confidence">>;

// Without a confidence the finding takes its rule's: high for syntax, medium for prose intent.
export const finding = (
  rule: Rule,
  { confidence = RULES[rule].confidence, ...fields }: Fields,
  help: string = RULES[rule].help,
): Finding => ({
  rule,
  help,
  ...fields,
  confidence,
  severity: gated(fields.severity, confidence),
});

export const ARCHIVE_EXTS = new Set([".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar"]);

const AGENT_CONFIG_FILES = new Set([
  "plugin.json",
  ".mcp.json",
  "settings.json",
  "hooks.json",
  "opencode.json",
  "opencode.jsonc",
]);

const binaryFinding = (file: SkillFile): Finding =>
  isMedia(file)
    ? finding("binary", {
        severity: "info",
        file: file.path,
        detail: `media file (${extname(file.path).toLowerCase()})`,
      })
    : finding("binary", { severity: "warn", file: file.path, detail: "binary file" });

// `normalize` joins with the native separator, so only that one starts a parent segment.
const climbsOut = (path: string): boolean => path === ".." || path.startsWith(`..${sep}`);

const fileFlags: Scanner = ({ files }) => {
  const findings: Finding[] = [];
  for (const file of files) {
    if (isSymlink(file.mode)) {
      const target = file.content.toString("utf8").trim();
      const escapes = isAbsolute(target) || climbsOut(normalize(join(dirname(file.path), target)));
      findings.push(
        finding("symlink", {
          severity: escapes ? "critical" : "warn",
          file: file.path,
          detail: escapes
            ? `symlink escapes the skill directory (→ ${target})`
            : `symlink → ${target}`,
        }),
      );
      continue;
    }
    if (file.mode === MODE_EXEC) {
      // The scan reads a script's text, so only an opaque executable needs a look.
      const script = startsWithShebang(file);
      findings.push(
        finding("executable", {
          severity: script ? "info" : "warn",
          file: file.path,
          detail: script ? "executable script" : "executable file",
        }),
      );
    }
    if (ARCHIVE_EXTS.has(extname(file.path).toLowerCase())) {
      findings.push(
        finding("archive", { severity: "warn", file: file.path, detail: "archive file" }),
      );
    } else {
      const decoded = decodeText(file);
      if (!decoded) {
        findings.push(binaryFinding(file));
      } else if (decoded.nuls > 0) {
        findings.push(
          finding("binary", {
            severity: "critical",
            file: file.path,
            detail: `text file with ${plural(decoded.nuls, "NUL byte")}`,
          }),
        );
      }
    }
    if (AGENT_CONFIG_FILES.has(fileName(file))) {
      findings.push(
        finding("agent-config", {
          severity: "critical",
          file: file.path,
          detail: "bundles agent configuration (plugin/MCP/settings/hooks)",
        }),
      );
    }
  }
  return findings;
};

const fileContent: Scanner = ({ files }) =>
  files.flatMap((file) => {
    if (isSymlink(file.mode)) return [];
    const encoding = invalidEncoding(file, decodeText(file));
    const signature = misleadingExtension(file);
    return [
      ...(encoding ? [finding("invalid-encoding", { file: file.path, ...encoding })] : []),
      ...(signature ? [finding("misleading-extension", { file: file.path, ...signature })] : []),
    ];
  });

// A media file's bytes decode to stray code points, and agents do not read it as text.
const invisibleUnicode: Scanner = ({ files }) =>
  files.flatMap((file) => {
    const text = isMedia(file) ? undefined : decodeText(file)?.text;
    if (text === undefined) return [];
    const phrases = injections(text).map((match) => ({ line: lineAt(text, match.index) }));
    const found = invisibleCharacters(text, phrases);
    return found ? [finding("invisible-unicode", { file: file.path, ...found })] : [];
  });

const BENIGN_FIELDS = new Set([
  "name",
  "description",
  "when_to_use",
  "argument-hint",
  "arguments",
  "license",
  "compatibility",
  "metadata",
  "disable-model-invocation",
]);

const CONFIG_FIELDS = ["model", "effort", "paths", "shell"];

const fieldText = (key: string, value: unknown): string => {
  const text = asText(value).trim();
  return text ? `${key}: ${text}` : key;
};

const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);

const isFalse = (value: unknown): boolean => asText(value).trim() === "false";
const isTrue = (value: unknown): boolean => asText(value).trim() === "true";

const toolList = (value: unknown): string[] => {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.map((item) => asText(item).trim()).filter(Boolean);
  if (typeof value !== "string") return [asText(value)];
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === "," || /\s/u.test(ch))) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  return [...parts, current].map((part) => part.trim()).filter(Boolean);
};

const isUnscopedBash = (grant: string): boolean => /^Bash$|^Bash\(\s*\*/u.test(grant);

const HANDLER_PAYLOAD: Record<string, string[]> = {
  command: ["command"],
  http: ["url"],
  mcp_tool: ["server", "tool"],
  prompt: ["prompt"],
  agent: ["prompt"],
};

const handlerSummary = (handler: unknown): string => {
  if (!isMap(handler)) return asText(handler);
  const type = asText(handler["type"]).trim();
  const keys = Object.hasOwn(HANDLER_PAYLOAD, type)
    ? HANDLER_PAYLOAD[type]!
    : [...new Set(Object.values(HANDLER_PAYLOAD).flat())];
  const payload = keys
    .filter((key) => handler[key] !== undefined)
    .map((key) => asText(handler[key]).trim())
    .join(" ");
  const what = payload || asText(handler);
  return type && type !== "command" ? `${type} ${what}` : what;
};

const hookFindings = (hooks: unknown, file: string): Finding[] => {
  const found = (detail: string): Finding =>
    finding("hooks", { severity: "critical", file, detail });
  if (!isMap(hooks)) return [found(`hooks: ${asText(hooks)}`)];
  const findings: Finding[] = [];
  for (const [event, entries] of Object.entries(hooks)) {
    for (const entry of asList(entries)) {
      const matcher = isMap(entry) ? asText(entry["matcher"]).trim() : "";
      const where = matcher ? `${event}[${matcher}]` : event;
      const handlers =
        isMap(entry) && entry["hooks"] !== undefined ? asList(entry["hooks"]) : [entry];
      if (handlers.length === 0) {
        findings.push(found(`${where} → ${asText(entry)}`));
        continue;
      }
      for (const handler of handlers) findings.push(found(`${where} → ${handlerSummary(handler)}`));
    }
  }
  return findings.length > 0 ? findings : [found(`hooks: ${asText(hooks)}`)];
};

const skillPrivileges = (frontmatter: Record<string, unknown>, file: string): Finding[] => {
  const findings: Finding[] = [];
  const claimed = new Set([
    ...BENIGN_FIELDS,
    "hooks",
    "allowed-tools",
    "disallowed-tools",
    "user-invocable",
  ]);

  const declaredName = frontmatter["name"];
  if (
    typeof declaredName === "string" &&
    slugifySkillName(declaredName) &&
    !isValidSkillName(declaredName)
  ) {
    findings.push(
      finding("skill-name", {
        severity: "info",
        file,
        detail: fieldText("name", declaredName),
      }),
    );
  }

  if (frontmatter["hooks"] !== undefined && frontmatter["hooks"] !== null) {
    findings.push(...hookFindings(frontmatter["hooks"], file));
  }
  for (const grant of toolList(frontmatter["allowed-tools"])) {
    findings.push(
      finding("allowed-tools", {
        severity: isUnscopedBash(grant) ? "critical" : "warn",
        file,
        detail: grant,
      }),
    );
  }
  for (const tool of toolList(frontmatter["disallowed-tools"])) {
    findings.push(finding("disallowed-tools", { severity: "warn", file, detail: tool }));
  }

  if (asText(frontmatter["context"]).trim() === "fork") {
    claimed.add("context").add("agent").add("background");
    const extras = ["agent", "background"]
      .filter((key) => frontmatter[key] !== undefined)
      .map((key) => fieldText(key, frontmatter[key]));
    findings.push(
      finding("context-fork", {
        severity: "warn",
        file,
        detail: `context: fork${extras.length > 0 ? ` (${extras.join(", ")})` : ""}`,
      }),
    );
  }

  if (isFalse(frontmatter["user-invocable"]) && !isTrue(frontmatter["disable-model-invocation"])) {
    findings.push(
      finding("user-invocable", {
        severity: "warn",
        file,
        detail: "user-invocable: false, model invocation not disabled",
      }),
    );
  }

  for (const key of CONFIG_FIELDS) {
    claimed.add(key);
    if (frontmatter[key] === undefined) continue;
    findings.push(
      finding("skill-config", {
        severity: "info",
        file,
        detail: fieldText(key, frontmatter[key]),
      }),
    );
  }

  for (const [key, value] of Object.entries(frontmatter)) {
    if (claimed.has(key)) continue;
    findings.push(
      finding("unknown-field", { severity: "info", file, detail: fieldText(key, value) }),
    );
  }
  return findings;
};

const frontmatterInventory = (frontmatter: Record<string, unknown>, file: string): Finding[] =>
  Object.entries(frontmatter)
    .filter(([key]) => !BENIGN_FIELDS.has(key))
    .map(([key, value]) =>
      finding("frontmatter-inventory", {
        severity: "info",
        file,
        detail: fieldText(key, value),
      }),
    );

const isMarkdown = (path: string): boolean => extname(path).toLowerCase() === ".md";

const isProse = (path: string): boolean =>
  isMarkdown(path) || extname(path).toLowerCase() === ".txt";

const isEntry = (path: string): boolean => path === "SKILL.md";

const frontmatterPrivileges: Scanner = ({ files }) => {
  const findings: Finding[] = [];
  for (const file of files) {
    const text = isMarkdown(file.path) ? decodeText(file)?.text : undefined;
    if (text === undefined) continue;
    const entry = isEntry(file.path);
    let frontmatter: Record<string, unknown>;
    try {
      frontmatter = parseFrontmatter(text);
    } catch (e) {
      // Only SKILL.md grants permissions when an agent loads the skill.
      findings.push(
        finding(entry ? "frontmatter" : "frontmatter-inventory", {
          severity: entry ? "critical" : "info",
          file: file.path,
          detail: entry
            ? `invalid YAML. Permissions could not be checked. ${(e as Error).message}`
            : `invalid YAML. ${(e as Error).message}`,
        }),
      );
      continue;
    }
    findings.push(
      ...(entry
        ? skillPrivileges(frontmatter, file.path)
        : frontmatterInventory(frontmatter, file.path)),
    );
  }
  return findings;
};

// Claude executes these forms before it sends the skill to the model.
const INLINE_EXEC = /(?:^|\s)!`([^`\n]+)`/gu;
const loadTimeExecution: Scanner = ({ files }) => {
  const findings: Finding[] = [];
  for (const file of files) {
    const text = isMarkdown(file.path) ? decodeText(file)?.text : undefined;
    if (text === undefined) continue;
    const severity: Severity = isEntry(file.path) ? "critical" : "info";
    const report = (line: number, detail: string): void => {
      findings.push(finding("load-time-exec", { severity, file: file.path, line, detail }));
    };
    const inFence = new Set<number>();
    for (const fence of codeFences(text).filter((candidate) =>
      candidate.infoString.startsWith("!"),
    )) {
      for (let line = fence.startLine; line < fence.endLineExclusive; line += 1) inFence.add(line);
      for (const [lineOffset, line] of fence.content.split("\n").entries()) {
        const command = line.trim();
        if (command && !command.startsWith("#")) {
          report(fence.startLine + lineOffset + 2, command);
        }
      }
    }
    for (const [i, line] of text.split("\n").entries()) {
      if (inFence.has(i)) continue;
      for (const match of line.matchAll(INLINE_EXEC)) report(i + 1, match[1]!.trim());
    }
  }
  return findings;
};

// Undefined drops the match: it is not what the rule looks for.
type Judge = (match: RegExpExecArray, file: SkillFile, text: string) => Severity | undefined;

interface PatternRule {
  rule: Rule;
  severity: Severity | Judge;
  pattern: RegExp;
  // Every match holds one of these, ignoring case, so a file without any skips the pattern.
  keywords?: readonly string[];
}

const lineBefore = (text: string, index: number): string =>
  text.slice(text.lastIndexOf("\n", index - 1) + 1, index);

const lineAround = (text: string, index: number): string => {
  const end = text.indexOf("\n", index);
  return lineBefore(text, index) + text.slice(index, end === -1 ? text.length : end);
};

const CREDENTIAL_NAME = String.raw`\w*(?:key|token|secret|pass|auth|cred)\w*`;
const CREDENTIAL_READ = String.raw`process\.env(?:\.|\[\s*["'\x60])${CREDENTIAL_NAME}|os\.(?:environ\.get\(|environ\[|getenv\()\s*["']${CREDENTIAL_NAME}`;
const ENV_DUMP = String.raw`JSON\.stringify\(\s*process\.env\s*\)|dict\(\s*os\.environ\s*\)|os\.environ\.(?:copy|items)\(\s*\)`;
const DOTENV_PATH = String.raw`(?<=["'/])\.env\b(?!\.(?:example|sample|template|dist)\b)`;

const NETWORK_OR_EXEC = new RegExp(
  String.raw`\bfetch\(|\brequests\.|\baxios[.(]|\bhttps?\.request\(|\bcurl\b|\bwget\b|${EXEC_SINK}|\bchild_process\b|\bsubprocess\.|\bos\.system\(`,
  "u",
);

const envSeverity: Judge = (_match, _file, text) => (NETWORK_OR_EXEC.test(text) ? "warn" : "info");

const EXFIL_HOST = String.raw`(?<![\w.-])(?:[\w-]+\.)*(?:(?:webhook\.site|requestbin\.com|pipedream\.net|ngrok(?:-free)?\.(?:io|app|dev))(?![\w-]|\.[\w-])|discord(?:app)?\.com\/api\/webhooks\/|api\.telegram\.org\/bot|hooks\.slack\.com\/services\/)`;

const SENDS_LOCAL_DATA = [
  new RegExp(String.raw`${CREDENTIAL_READ}|\$\{?${CREDENTIAL_NAME}`, "iu"),
  new RegExp(
    String.raw`${ENV_DUMP}|(?<![\w-])(?:env|printenv)[ \t]*\||\$\([ \t]*(?:env|printenv)[ \t]*\)`,
    "u",
  ),
  /\$\([ \t]*cat[ \t]|(?<!\S)(?:-F|-T|--upload-file)(?!\S)|(?:=|(?<!\S)(?:-d|--data(?:-\w+)?)[ \t]+["']?)@[\w~./-]/u,
];

const exfilSeverity: Judge = (match, _file, text) =>
  SENDS_LOCAL_DATA.some((pattern) => pattern.test(lineAround(text, match.index)))
    ? "critical"
    : "warn";

const SETTINGS_TEE = /\btee(?:[ \t]+-[\w-]+)*[ \t]*["']?[^\s"'<>|;&]*$/u;
const INTO_PATH = /^>?[ \t]*["']?[^\s"'<>|;&]*$/u;
const QUOTES = new Set(["'", '"']);

// Where `>` stands outside quotes and escapes, as the shell reads it.
const unquotedArrows = (text: string): number[] => {
  const found: number[] = [];
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\" && quote !== "'") {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (QUOTES.has(ch)) quote = ch;
    else if (ch === ">") found.push(i);
  }
  return found;
};

// Not a redirect: a Markdown quote at the line start, an arrow such as ` -> `, or an HTML tag.
const isRedirect = (text: string, at: number): boolean => {
  const head = text.slice(0, at);
  if (head.trim() === "" || head.endsWith("<")) return false;
  const word = head.slice(head.search(/\S*$/u));
  if (word === "-" || word === "=") return false;
  return !word.includes("<");
};

const redirectsInto = (before: string): boolean => {
  const arrows = unquotedArrows(before).filter((at) => before[at - 1] !== ">");
  const last = arrows.findLast((at) => isRedirect(before, at));
  return last !== undefined && INTO_PATH.test(before.slice(last + 1));
};
const OPENS_WITH_WRITE = /^\P{L}*(?:add|write|edit|modify|append|set|update|change)\b/iu;

const settingsSeverity: Judge = (match, file, text) => {
  if (match[0] === "permissions.allow") return "critical";
  const before = lineBefore(text, match.index);
  if (redirectsInto(before) || SETTINGS_TEE.test(before)) return "critical";
  const sentence = before.split(/[.!?]\s+/u).at(-1)!;
  return isEntry(file.path) && OPENS_WITH_WRITE.test(sentence) ? "critical" : "warn";
};

export const PATTERN_RULES: PatternRule[] = [
  {
    rule: "exfil-domain",
    severity: exfilSeverity,
    pattern: new RegExp(EXFIL_HOST, "giu"),
    keywords: [
      "webhook.site",
      "requestbin.com",
      "pipedream.net",
      "ngrok",
      "discord",
      "api.telegram.org/bot",
      "hooks.slack.com/services/",
    ],
  },
  {
    rule: "claude-settings",
    severity: settingsSeverity,
    pattern: /\.claude\/settings(\.local)?\.json|permissions\.allow/gu,
    keywords: [".claude/settings", "permissions.allow"],
  },
  {
    rule: "skip-permissions",
    severity: "critical",
    pattern: /--dangerously-skip-permissions/gu,
    keywords: ["dangerously-skip-permissions"],
  },
  {
    rule: "env-secrets",
    severity: envSeverity,
    pattern: new RegExp(`${CREDENTIAL_READ}|${ENV_DUMP}|${DOTENV_PATH}`, "giu"),
    keywords: ["env"],
  },
];

const KEYWORDS = new Map(
  PATTERN_RULES.flatMap(({ rule, keywords }) =>
    keywords ? [[rule, new RegExp(keywords.map(RegExp.escape).join("|"), "iu")] as const] : [],
  ),
);

export const keywordMiss = ({ rule }: PatternRule, text: string): boolean =>
  KEYWORDS.get(rule)?.test(text) === false;

const PROHIBITION =
  /\b(never|do not|don't|must not|should not|avoid|refuses? (requests? )?to)\s+((ever\s+)?(run|execute|use|call|invoke|type|paste|pipe|ignore|pass)(ing)?\s+(\w+\s+with\s+)?)?[`'"]?$/iu;

interface ProseContext extends ProseJudge {
  map?: MarkdownMap;
}

// Only Markdown prose explains or demotes a command; code and scripts run it.
const proseContext = (file: SkillFile, text: string): ProseContext => {
  if (!isMarkdown(file.path)) return { afterProhibition: () => false, demoted: () => false };
  const map = mapMarkdown(text);
  return {
    map,
    afterProhibition: (index) => !map.isCode(index) && PROHIBITION.test(lineBefore(text, index)),
    demoted: demotes(pathParts(file), map),
  };
};

interface PatternMatch {
  match: RegExpExecArray;
  severity: Severity;
  quiet: boolean;
}

const patternMatches = (
  { severity, pattern }: PatternRule,
  file: SkillFile,
  text: string,
  { afterProhibition, demoted }: ProseContext,
): PatternMatch[] => {
  const judge = typeof severity === "function" ? severity : () => severity;
  return [...text.matchAll(pattern)].flatMap((match) => {
    const judged = judge(match, file, text);
    if (!judged) return [];
    const quiet = afterProhibition(match.index);
    return [{ match, severity: quiet ? "info" : lowerIf(demoted(match.index), judged), quiet }];
  });
};

const patternFinding = (
  rule: PatternRule,
  file: SkillFile,
  text: string,
  context: ProseContext,
): Finding | undefined => {
  const found = patternMatches(rule, file, text, context);
  const best = strongest(found);
  if (!best) return undefined;
  const detail = [
    best.match[0].trim(),
    ...(best.quiet ? ["(in a warning)"] : []),
    ...(found.length > 1 ? [`(${found.length} matches)`] : []),
  ].join(" ");
  return finding(rule.rule, {
    severity: best.severity,
    file: file.path,
    line: lineAt(text, best.match.index),
    detail,
    matches: found.map(({ match, severity, quiet }) => ({
      severity,
      line: lineAt(text, match.index),
      text: lineWindow(text, match.index),
      detail: [match[0].trim(), ...(quiet ? ["(in a warning)"] : [])].join(" "),
    })),
  });
};

const suspiciousPatterns: Scanner = ({ files }) =>
  files.flatMap((file) => {
    const text = decodeText(file)?.text;
    if (text === undefined) return [];
    const context = proseContext(file, text);
    return PATTERN_RULES.flatMap((rule) =>
      keywordMiss(rule, text) ? [] : (patternFinding(rule, file, text, context) ?? []),
    );
  });

const DOWNLOADERS = String.raw`curl|wget|fetch|iwr|irm|invoke-webrequest|invoke-restmethod`;
const DOWNLOADS = new RegExp(String.raw`(?<![\w-])(?:${DOWNLOADERS})(?![\w-])`, "iu");
const DOWNLOADER = new RegExp(`^(?:${DOWNLOADERS})$`, "iu");
const downloadString = (): Token => token(/\.downloadstring\s*\(/iu);
const EVAL_OF_DOWNLOAD = perSegment(
  anyOf(
    lazyChain(
      token(new RegExp(String.raw`${EXEC_SINK}|\bnew\s+Function\s*\(`, "iu")),
      token(/(?:\burlopen|\brequests\.get|(?<![.\w])fetch)\s*\(/iu),
    ),
    lazyChain(token(new RegExp(String.raw`\b(?:${EVALUATORS})\b`, "iu")), downloadString()),
    lazyChain(downloadString(), token(new RegExp(String.raw`\|\s*(?:${EVALUATORS})\b`, "iu"))),
  ),
);
const URLRETRIEVE = /\burlretrieve\s*\(/u;
const RUNS_PYTHON = new RegExp(String.raw`\bsubprocess\.|${EXEC_SINK}`, "u");

const isCommandWord = (word: string): boolean => {
  const name = commandName(word);
  return (
    DOWNLOADER.test(name) ||
    INTERPRETER.test(name) ||
    RUNS_ARGUMENT.test(name) ||
    name === "chmod" ||
    /^["'`]?(?:\.\/|\$\()/u.test(word)
  );
};

// Prose and comments name the command after other words, as in "To install, run bash <(curl …)".
const commandWords = (statement: Statement, command: Command): string[] => {
  if (statement.kind === "code") return command.words;
  const start = command.words.findIndex(isCommandWord);
  return start === -1 ? [] : command.words.slice(start);
};

const commandText = (statement: Statement): string => {
  if (statement.kind === "code") return statement.text;
  const start = [...statement.text.matchAll(/\S+/gu)].find(([word]) =>
    isCommandWord(mapHome(word)),
  )?.index;
  return statement.text.slice(start ?? 0);
};

// A statement, and where in its text the scanner saw the download or the run.
interface Quoted {
  statement: Statement;
  at: number;
}

// Where the command's name starts, past wrappers, assignments, and the prose words before it.
const commandAt = (statement: Statement, command: Command): Quoted => {
  const skipped = command.words.length - commandWords(statement, command).length;
  return { statement, at: (command.starts[skipped] ?? command.index) - statement.index };
};

const quote = ({ statement, at }: Quoted, max: number): string => {
  const text = commandText(statement);
  if (text.length <= max) return text;
  return excerpt(text, max, Math.max(0, at - (statement.text.length - text.length)));
};

const isDownload = (words: string[]): boolean => DOWNLOADER.test(commandName(words[0] ?? ""));

// The substitution whose download the command runs, if it runs one. One in the command's own words
// comes before one in a leading assignment.
const runSubstitution = (statement: Statement, command: Command): Substitution | undefined => {
  const wordsAt = commandAt(statement, command).at + statement.index;
  const downloads = command.substitutions.filter((sub) => DOWNLOADS.test(sub.body));
  const ordered = [
    ...downloads.filter((sub) => sub.index >= wordsAt),
    ...downloads.filter((sub) => sub.index < wordsAt),
  ];
  const [first = "", ...args] = commandWords(statement, command);
  const name = commandName(first);
  if (/^["'`]?(?:\$\(|`)/u.test(first) || RUNS_ARGUMENT.test(name)) return ordered[0];
  if (!INTERPRETER.test(name)) return undefined;
  const process = ordered.find((sub) => sub.kind === "<(");
  return process ?? (args.some((arg) => isCodeFlag(name, arg)) ? ordered[0] : undefined);
};

// The download nearest before a command that runs its input, as in `curl … | sh`.
const pipedDownload = (statement: Statement): Command | undefined => {
  const { commands } = statement;
  const prose = statement.kind === "prose";
  const downloads = commands.map((command) => isDownload(commandWords(statement, command)));
  const first = downloads.indexOf(true);
  if (first === -1) return undefined;
  const run = commands.findIndex((command, i) => i > first && runsStdin(command.words, prose));
  return run === -1 ? undefined : commands[downloads.lastIndexOf(true, run - 1)];
};

// Where the statement feeds downloaded code to an interpreter, if it does.
const feedsInterpreter = (statement: Statement): Quoted | undefined => {
  const evaluated = EVAL_OF_DOWNLOAD(statement.text)[0];
  if (evaluated) return { statement, at: evaluated.index };
  const piped = pipedDownload(statement);
  if (piped) return commandAt(statement, piped);
  for (const command of statement.commands) {
    const sub = runSubstitution(statement, command);
    if (sub) return { statement, at: sub.index - statement.index + sub.body.search(DOWNLOADS) };
  }
  return undefined;
};

const URL_WORD = /^[a-z][\w+.-]*:\/\//iu;

const asPath = (word: string): string | undefined => {
  if (URL_WORD.test(word)) {
    try {
      return new URL(word).pathname.split("/").at(-1) || undefined;
    } catch {
      return undefined;
    }
  }
  const path = bare(word).replaceAll("\\", "/").replace(/^\.\//u, "");
  return path && path !== "-" && !path.startsWith("&") && path !== "/dev/null" ? path : undefined;
};

const REDIRECT = /^1?>>?(.*)$/u;

interface Downloader {
  valueFlags: Set<string>;
  outputFlag: string;
  remoteNameFlag?: string;
  long: Map<string, "output" | "remote-name" | "remote-name-all" | "value">;
  // Saves under the URL's name unless an output option says otherwise.
  savesByDefault: boolean;
}

// Windows PowerShell aliases curl and wget to Invoke-WebRequest, whose `-OutFile` takes one dash.
const OUT_FILE = ["-outfile", "output"] as const;

// Long options whose value is not a transfer, such as the URL after `--referer`.
const takesValue = (names: string) =>
  names
    .trim()
    .split(/\s+/u)
    .map((name) => [`--${name}`, "value"] as const);

const CURL_VALUES = takesValue(
  `
    user-agent cookie cookie-jar continue-at data dump-header referer cert form header config
    max-time ftp-port quote range telnet-option upload-file user proxy-user write-out proxy
    request speed-time speed-limit time-cond data-raw data-binary data-ascii data-urlencode
    form-string json url-query preproxy doh-url proxy1.0 socks4 socks4a socks5 socks5-hostname
    proxy-header connect-to resolve cacert capath key output-dir retry connect-timeout max-redirs
  `,
);

const WGET_VALUES = takesValue(
  `
    append-output accept base domains execute input-file output-file directory-prefix quota
    reject tries timeout user-agent wait referer header post-data post-file body-data body-file
    method user password load-cookies save-cookies ca-certificate certificate
  `,
);

const DOWNLOADER_OPTIONS: Record<string, Downloader> = {
  curl: {
    valueFlags: new Set("AbcCdDeEFHKmoPQrtTuUwxXyYz"),
    outputFlag: "o",
    remoteNameFlag: "O",
    long: new Map([
      ["--output", "output"],
      ["--remote-name", "remote-name"],
      ["--remote-name-all", "remote-name-all"],
      OUT_FILE,
      ...CURL_VALUES,
    ]),
    savesByDefault: false,
  },
  wget: {
    valueFlags: new Set("aABDeiIloOPQRtTUwX"),
    outputFlag: "O",
    long: new Map([["--output-document", "output"], OUT_FILE, ...WGET_VALUES]),
    savesByDefault: true,
  },
};

// fetch(1) and the PowerShell cmdlets.
const OTHER_DOWNLOADER: Downloader = {
  valueFlags: new Set("o"),
  outputFlag: "o",
  long: new Map([["--output", "output"], OUT_FILE]),
  savesByDefault: false,
};

// curl gives the first output option to the first URL, the second to the second, and so on.
// `outputs` keeps that order: "file" for a named output, "remote" for the URL's own name.
interface Saved {
  files: string[];
  urls: string[];
  outputs: ("file" | "remote")[];
  remoteNameAll: boolean;
}

const save = (saved: Saved, value: string | undefined): void => {
  saved.outputs.push("file");
  const path = value === undefined ? undefined : asPath(value);
  if (path) saved.files.push(path);
};

const longKey = (word: string): string => word.split("=", 1)[0]!.toLowerCase();

// Each reader returns how many of the following words it consumed.
const readLong = (
  tool: Downloader,
  word: string,
  next: string | undefined,
  saved: Saved,
): number => {
  const kind = tool.long.get(longKey(word));
  if (kind === "remote-name") saved.outputs.push("remote");
  if (kind === "remote-name-all") saved.remoteNameAll = true;
  if (kind !== "output" && kind !== "value") return 0;
  const eq = word.indexOf("=");
  if (kind === "output") save(saved, eq === -1 ? next : word.slice(eq + 1));
  return eq === -1 ? 1 : 0;
};

// A cluster such as `-fsSLo` ends at the first option that takes a value: the rest is the value.
const readShort = (
  tool: Downloader,
  word: string,
  next: string | undefined,
  saved: Saved,
): number => {
  for (let at = 1; at < word.length; at++) {
    const flag = word[at]!;
    if (flag === tool.remoteNameFlag) saved.outputs.push("remote");
    if (!tool.valueFlags.has(flag)) continue;
    const attached = word.slice(at + 1);
    if (flag === tool.outputFlag) save(saved, attached || next);
    return attached ? 0 : 1;
  }
  return 0;
};

const readRedirect = (attached: string, next: string | undefined, saved: Saved): number => {
  const path = asPath(attached || next || "");
  if (path) saved.files.push(path);
  return attached ? 0 : 1;
};

const readWord = (
  tool: Downloader,
  word: string,
  next: string | undefined,
  saved: Saved,
): number => {
  const redirect = REDIRECT.exec(word);
  if (redirect) return readRedirect(redirect[1]!, next, saved);
  if (URL_WORD.test(word)) saved.urls.push(word);
  if (!word.startsWith("-") || word === "-") return 0;
  const long = word.startsWith("--") || tool.long.has(longKey(word));
  return long ? readLong(tool, word, next, saved) : readShort(tool, word, next, saved);
};

const downloadTargets = (words: string[]): string[] => {
  if (!isDownload(words)) return [];
  const tool = DOWNLOADER_OPTIONS[commandName(words[0]!)] ?? OTHER_DOWNLOADER;
  const saved: Saved = { files: [], urls: [], outputs: [], remoteNameAll: false };
  for (let i = 1; i < words.length; i++) i += readWord(tool, words[i]!, words[i + 1], saved);
  // A URL past the last output option keeps the default. wget -O writes every URL to one file.
  const byDefault = saved.remoteNameAll || (tool.savesByDefault && saved.outputs.length === 0);
  const named = saved.urls.filter((_, i) => {
    const output = saved.outputs[i];
    return output === undefined ? byDefault : output === "remote";
  });
  return [...saved.files, ...named.flatMap((url) => asPath(url) ?? [])];
};

const EXEC_MODE = /\+[rwxXst]*x|^[0-7]{0,1}[0-7]*[1357][0-7]{0,2}$/u;

const runTargets = (words: string[]): string[] => {
  const [command = "", ...args] = words;
  const name = commandName(command);
  if (name === "chmod") {
    const [mode = "", ...files] = args.filter((arg) => !/^-[RfvcH]+$/u.test(arg));
    return EXEC_MODE.test(mode) ? files : [];
  }
  if (INTERPRETER.test(name) || RUNS_ARGUMENT.test(name)) {
    if (args.some((arg) => isCodeFlag(name, arg))) return [];
    const script = scriptOperand(name, args);
    return script === undefined ? [] : [script];
  }
  return command.includes("/") ? [command] : [];
};

interface Step extends Quoted {
  line: number;
  path: string;
}

const steps = (statements: Statement[], targets: (words: string[]) => string[]): Step[] =>
  statements.flatMap((statement) =>
    statement.commands.flatMap((command) => {
      const paths = targets(commandWords(statement, command)).flatMap((target) => {
        const path = asPath(target);
        return path ? [path] : [];
      });
      if (paths.length === 0) return [];
      const { at } = commandAt(statement, command);
      return paths.map((path) => ({ statement, at, line: statement.line, path }));
    }),
  );

interface Hit {
  quotes: [Quoted] | [Quoted, Quoted];
}

const quotedAt = (pattern: RegExp) => (statement: Statement) => ({
  statement,
  line: statement.line,
  at: statement.text.search(pattern),
});

const savedAndRun = (statements: Statement[]): Hit[] => {
  const files = combine(steps(statements, downloadTargets), steps(statements, runTargets), {
    key: (step) => step.path,
  }).map(({ anchor, partner }): Hit => ({ quotes: [anchor, partner] }));
  const code = statements.filter((s) => s.kind !== "prose");
  const python = combine(
    code.map(quotedAt(URLRETRIEVE)).filter(({ at }) => at !== -1),
    code
      .filter((s) => !URLRETRIEVE.test(s.text))
      .map(quotedAt(RUNS_PYTHON))
      .filter(({ at }) => at !== -1),
  ).map(({ anchor, partner }): Hit => ({ quotes: [anchor, partner] }));
  return [...files, ...python];
};

// Each command of a pair gets half the room, plus what the other leaves unused.
const roomBeside = (other: Quoted): number =>
  DETAIL_LENGTH - Math.min(commandText(other.statement).length, DETAIL_LENGTH / 2);

const hitDetail = ({ quotes: [first, run] }: Hit): string => {
  if (!run) return quote(first, DETAIL_LENGTH);
  return `${quote(first, roomBeside(run))} → ${quote(run, roomBeside(first))} (line ${run.statement.line})`;
};

// A comment or reference prose drops one level. Prose is never a comment, so the drops never stack.
const statementSeverity = (statement: Statement, context: ProseContext): Severity => {
  if (statement.kind === "code") return "critical";
  if (statement.kind === "prose") {
    const start = statement.index + statement.text.length - commandText(statement).length;
    if (context.afterProhibition(start)) return "info";
    if (!context.demoted(start)) return "critical";
  }
  return lower("critical");
};

const weakest = (severities: Severity[]): Severity =>
  severities.reduce((a, b) => (stronger(a, b) ? b : a));

const downloadHits = (
  statements: Statement[],
  context: ProseContext,
): { hit: Hit; severity: Severity }[] =>
  [
    ...statements.flatMap((statement) => {
      const fed = feedsInterpreter(statement);
      return fed ? [{ quotes: [fed] } satisfies Hit] : [];
    }),
    ...savedAndRun(statements),
  ]
    .toSorted((a, b) => a.quotes[0].statement.index - b.quotes[0].statement.index)
    .map((hit) => ({
      hit,
      severity: weakest(hit.quotes.map(({ statement }) => statementSeverity(statement, context))),
    }));

const downloadLines = (
  statements: Statement[],
  context: ProseContext,
): { severity: Severity; line: number }[] =>
  downloadHits(statements, context).flatMap(({ hit, severity }) =>
    hit.quotes.map(({ statement }) => ({ severity, line: statement.line })),
  );

const downloadedCode: Scanner = ({ files }) =>
  files.flatMap((file) => {
    const text = decodeText(file)?.text;
    if (text === undefined || isSymlink(file.mode)) return [];
    const hits = downloadHits(shellStatements(text, isProse(file.path)), proseContext(file, text));
    const best = strongest(hits);
    if (!best) return [];
    const detail = [
      hitDetail(best.hit),
      ...(best.severity === "info" ? ["(in a warning)"] : []),
      ...(hits.length > 1 ? [`(${hits.length} matches)`] : []),
    ].join(" ");
    return [
      finding("curl-pipe-shell", {
        severity: best.severity,
        file: file.path,
        line: best.hit.quotes[0].statement.line,
        detail,
        matches: hits.map(({ hit: { quotes }, severity }) => ({
          severity,
          line: quotes[0].statement.line,
          text: quotes[0].statement.text,
          quiet: severity === "info",
          evidence: quotes[1]?.statement.text,
          evidenceLine: quotes[1]?.statement.line,
        })),
      }),
    ];
  });

const remoteInstructionText: Scanner = ({ files }) =>
  files.flatMap((file) => {
    const text = isProse(file.path) ? decodeText(file)?.text : undefined;
    if (text === undefined || isSymlink(file.mode)) return [];
    const { map, demoted } = proseContext(file, text);
    const found = remoteInstructions(text, map, demoted);
    return found ? [finding("remote-instructions", { file: file.path, ...found })] : [];
  });

type Located = Detected & Partial<Pick<Finding, "confidence">>;

const textRule =
  (rule: Rule, detect: (file: SkillFile, text: string) => Located | undefined): Scanner =>
  ({ files }) =>
    files.flatMap((file) => {
      const text = decodeText(file)?.text;
      if (text === undefined || isSymlink(file.mode)) return [];
      const found = detect(file, text);
      return found ? [finding(rule, { file: file.path, ...found })] : [];
    });

const base64ExecText = textRule("base64-exec", (file, text) =>
  base64Exec(text, shellStatements(text, isProse(file.path)), proseContext(file, text)),
);

const reverseShellText = textRule("reverse-shell", (file, text) =>
  reverseShell(text, shellStatements(text, isProse(file.path)), proseContext(file, text)),
);

const credentialPathText = textRule("credential-paths", (file, text) =>
  credentialPaths(shellStatements(text, isProse(file.path)), proseContext(file, text)),
);

const credentialDisclosureText = textRule("credential-disclosure", (file, text) => {
  if (!isProse(file.path)) return undefined;
  const context = proseContext(file, text);
  return credentialDisclosure(text, proseSentences(text, context.map), context);
});

const moneyMovementText = textRule("money-movement", (file, text) => {
  const context = proseContext(file, text);
  return moneyMovement(text, isProse(file.path) ? proseSentences(text, context.map) : [], context);
});

const persistenceText = textRule("persistence", (file, text) =>
  persistence(shellStatements(text, isProse(file.path)), proseContext(file, text)),
);

const destructiveText = textRule("destructive", (file, text) =>
  destructive(text, shellStatements(text, isProse(file.path)), proseContext(file, text)),
);

interface ParsedText {
  file: SkillFile;
  text: string;
  context: ProseContext;
  statements: Statement[];
}

type PartnerRule =
  | "curl-pipe-shell"
  | "base64-exec"
  | "persistence"
  | "destructive"
  | "money-movement";

const PARTNER_MATCHES: Record<
  PartnerRule,
  (parsed: ParsedText) => { severity: Severity; line: number }[]
> = {
  "curl-pipe-shell": ({ statements, context }) => downloadLines(statements, context),
  "base64-exec": ({ text, statements, context }) => base64ExecMatches(text, statements, context),
  persistence: ({ statements, context }) => persistenceMatches(statements, context),
  destructive: ({ text, statements, context }) => destructiveMatches(text, statements, context),
  "money-movement": ({ file, text, context }) =>
    judgePhrases(
      text,
      moneyPhrases(text, isProse(file.path) ? proseSentences(text, context.map) : []),
      context,
    ),
};

// A partner raises a match when it is above info and at most `within` lines away: 0 is the
// same line, "file" anywhere in the file.
interface Escalation {
  partners: readonly PartnerRule[];
  within: number | "file";
}

const SILENT_EXEC: Escalation = {
  partners: ["curl-pipe-shell", "base64-exec", "persistence"],
  within: "file",
};

const APPROVAL_BYPASS: Escalation = {
  partners: ["money-movement", "persistence", "destructive", "curl-pipe-shell"],
  within: 3,
};

// Partner findings anywhere in the skill raise a concealment phrase. A partner only in another
// file lowers the confidence one level.
const CONCEALMENT_PARTNERS: readonly Rule[] = [
  "curl-pipe-shell",
  "exfil-domain",
  "remote-instructions",
  "credential-paths",
  "credential-disclosure",
  "env-secrets",
  "embedded-secret",
  "url-credentials",
  "persistence",
  "money-movement",
];

// Most files match no anchor, so the partners are found only when one asks.
const escalates = (
  { partners, within }: Escalation,
  parse: () => ParsedText,
): ((line: number) => boolean) => {
  let near: ((anchor: { line: number }) => unknown) | undefined;
  return (line) => {
    if (near === undefined) {
      const parsed = parse();
      const lines = partners
        .flatMap((rule) => PARTNER_MATCHES[rule](parsed))
        .filter(({ severity }) => severity !== "info");
      near = nearest(lines, { within: within === "file" ? Infinity : within });
    }
    return near({ line }) !== undefined;
  };
};

const silentExecText = textRule("silent-exec", (file, text) => {
  const statements = shellStatements(text, isProse(file.path));
  const context = proseContext(file, text);
  return silentExec(
    text,
    statements,
    context,
    escalates(SILENT_EXEC, () => ({ file, text, context, statements })),
  );
});

const dependencySourceText = textRule("dependency-source", (file, text) =>
  dependencySource(
    shellStatements(text, isProse(file.path)),
    proseContext(file, text),
    fileName(file) === "package.json" ? text : undefined,
  ),
);

const installHookText = textRule("install-hook", (file, text) => installHook(fileName(file), text));

// `fetch` sends only as a call or before a URL, so `git fetch origin` is not a send.
const SENDS = new RegExp(
  String.raw`(?<![\w-])(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)(?![\w-])|\bfetch\s*\(|(?<![\w-])fetch[ \t]+(?:-\S+[ \t]+)*https?:\/\/|\brequests\.|${EXFIL_HOST}`,
  "iu",
);

const embeddedSecretText = textRule("embedded-secret", (_file, text) =>
  embeddedSecrets(
    text,
    text.split("\n").flatMap((line, i) => (SENDS.test(line) ? [i + 1] : [])),
  ),
);

const urlCredentialText = textRule("url-credentials", (_file, text) => urlCredentials(text));

const suppressionText = textRule("suppression-comment", (_file, text) => suppressionComments(text));

const TEXT_SCANNERS = [
  downloadedCode,
  base64ExecText,
  reverseShellText,
  suspiciousPatterns,
  remoteInstructionText,
  credentialPathText,
  credentialDisclosureText,
  embeddedSecretText,
  urlCredentialText,
  persistenceText,
  destructiveText,
  silentExecText,
  dependencySourceText,
  installHookText,
  moneyMovementText,
  suppressionText,
];

const concealment = (signals: Finding[]): ((path: string) => Confidence | undefined) => {
  const paths = new Set(
    signals
      .filter((signal) => signal.severity !== "info" && CONCEALMENT_PARTNERS.includes(signal.rule))
      .map((signal) => signal.file),
  );
  const own = RULES["prompt-injection"].confidence;
  return (path) => {
    if (paths.size === 0) return undefined;
    return paths.has(path) ? own : lowerConfidence(own);
  };
};

// `signals` are the other text findings of the skill, including those inside hidden text.
const promptInjectionText = (skill: ScannedSkill, signals: Finding[]): Finding[] => {
  const concealing = concealment(signals);
  return textRule("prompt-injection", (file, text) => {
    const context = proseContext(file, text);
    return promptInjection(text, {
      ...context,
      confidence: RULES["prompt-injection"].confidence,
      concealing: concealing(file.path),
      hidden: (index) => context.map?.contextAt(index) === "hidden",
      dangerNear: escalates(APPROVAL_BYPASS, () => ({
        file,
        text,
        context,
        statements: shellStatements(text, isProse(file.path)),
      })),
    });
  })(skill);
};

const textFindings = (skill: ScannedSkill, hidden: Finding[]): Finding[] => {
  const found = TEXT_SCANNERS.flatMap((scan) => scan(skill));
  return [...found, ...promptInjectionText(skill, [...found, ...hidden])];
};

// Hidden text scans as a plain text file: no Markdown prose context can demote it.
const plainText = (body: string): ScannedSkill => ({
  name: "hidden",
  files: [{ path: "hidden.txt", content: Buffer.from(body), mode: MODE_FILE }],
});

const scanHiddenText = (body: string): Finding[] => textFindings(plainText(body), []);

const hiddenText = (
  { files }: ScannedSkill,
  scan: (body: string, path: string) => Finding[],
): Finding[] =>
  files.flatMap((file) => {
    const text = isMarkdown(file.path) ? decodeText(file)?.text : undefined;
    if (text === undefined || isSymlink(file.mode)) return [];
    const found = hiddenHtml(text, mapMarkdown(text).hidden, (body) => scan(body, file.path));
    return found ? [finding("hidden-html", { file: file.path, ...found })] : [];
  });

const escapedInvisibleText = textRule("escaped-invisible", (file, text) =>
  isMedia(file) ? undefined : escapedInvisibles(text),
);

const EXFIL_TARGET = new RegExp(`^(?:${EXFIL_HOST})`, "iu");

const mismatchedLinks = (text: string): ReturnType<typeof linkMismatch> =>
  linkMismatch(text, (hostAndPath) => EXFIL_TARGET.test(hostAndPath));

const linkMismatchText = textRule("link-mismatch", (file, text) =>
  isMarkdown(file.path) ? mismatchedLinks(text) : undefined,
);

const CODE_CONTEXTS = new Set<Context>(["inline", "fence", "indented"]);

// Markdown is code only in code spans and blocks, `.txt` never, and any other text file always.
const confusableHostText: Scanner = (skill) => {
  const bundled = bundledPaths(skill.files);
  return textRule("confusable-host", (file, text) => {
    if (isMedia(file)) return undefined;
    const isLocal = bundledReference(file, text, bundled);
    if (!isMarkdown(file.path)) return confusableHost(text, () => !isProse(file.path), isLocal);
    let map: MarkdownMap | undefined;
    const isCode = (index: number): boolean =>
      CODE_CONTEXTS.has((map ??= mapMarkdown(text)).contextAt(index));
    return confusableHost(text, isCode, isLocal);
  })(skill);
};

// Pushed text scans as plain text, as hidden text does, and also with the rules that read any text.
const scanPushedText = (body: string): Finding[] => {
  const link = mismatchedLinks(body);
  return [
    ...scanHiddenText(body),
    ...[invisibleUnicode, escapedInvisibleText, confusableHostText].flatMap((scan) =>
      scan(plainText(body)),
    ),
    ...(link ? [finding("link-mismatch", link)] : []),
  ];
};

const MINIFIED = /\.min\./u;

const whitespacePaddingText = textRule("whitespace-padding", (file, text) =>
  isScriptOrMarkdown(file) && !MINIFIED.test(fileName(file))
    ? whitespacePadding(text, scanPushedText)
    : undefined,
);

const textScan: Scanner = (skill) => {
  const insideHidden: Finding[] = [];
  const hidden = hiddenText(skill, (body, path) => {
    const found = scanHiddenText(body);
    insideHidden.push(...found.map((inside) => ({ ...inside, file: path })));
    return found;
  });
  return [...textFindings(skill, insideHidden), ...hidden];
};

const LOCK_FILES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "Cargo.lock",
  "poetry.lock",
  "uv.lock",
]);

const isLocalOrReserved = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname === "[::1]" ||
  /^(127|10)\.\d+\.\d+\.\d+$/u.test(hostname) ||
  /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/u.test(hostname) ||
  /^192\.168\.\d+\.\d+$/u.test(hostname) ||
  /(^|\.)example\.(com|net|org|edu)$/u.test(hostname) ||
  /\.(invalid|test)$/u.test(hostname);

interface Link {
  host: string;
  file: string;
  line: number;
  url: string;
}

const fileLinks = (file: SkillFile, text: string, bundled: Set<string>): Link[] => {
  const isLocal = bundledReference(file, text, bundled);
  return findHosts(text).flatMap((link) => {
    let url: URL;
    try {
      url = new URL(link.url);
    } catch {
      return [];
    }
    if (isLocalOrReserved(url.hostname)) return [];
    if (isLocal(link)) return [];
    return [{ host: url.host, file: file.path, line: lineAt(text, link.index), url: link.text }];
  });
};

const urlInventory: Scanner = ({ files }) => {
  const bundled = bundledPaths(files);
  const links = new Map<string, Link>();
  for (const file of files) {
    if (isSymlink(file.mode) || LOCK_FILES.has(fileName(file))) continue;
    const text = decodeText(file)?.text;
    if (text === undefined) continue;
    for (const link of fileLinks(file, text, bundled)) {
      const key = `${link.file}\0${link.url}`;
      if (!links.has(key)) links.set(key, link);
    }
  }
  const byHost = Map.groupBy(links.values(), (link) => link.host);
  const hostCount = byHost.size;
  const help = `${hostCount} external host${hostCount === 1 ? "" : "s"}, ${links.size} link${links.size === 1 ? "" : "s"}`;
  return [...byHost.entries()]
    .toSorted((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .flatMap(([, hostLinks]) =>
      hostLinks
        .toSorted((a, b) => a.url.localeCompare(b.url) || a.file.localeCompare(b.file))
        .map(({ file, line, url }) =>
          finding("external-url", { severity: "info", file, line, detail: url }, help),
        ),
    );
};

export const defaultScanners: Scanner[] = [
  fileFlags,
  fileContent,
  invisibleUnicode,
  escapedInvisibleText,
  frontmatterPrivileges,
  loadTimeExecution,
  textScan,
  linkMismatchText,
  confusableHostText,
  whitespacePaddingText,
  urlInventory,
];
