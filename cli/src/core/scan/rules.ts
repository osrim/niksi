import { isAbsolute, normalize, join, dirname, extname, sep } from "node:path";
import { isSymlink, MODE_EXEC, startsWithShebang, type SkillFile } from "../skill/files.ts";
import { asText, parseFrontmatter } from "../skill/frontmatter.ts";
import { isValidSkillName, slugifySkillName } from "../skill/name.ts";
import { lineAt, lineWindow, type Fence } from "../skill/text.ts";
import { fileName } from "./archive.ts";
import { base64Exec } from "./base64-exec.ts";
import { combine, nearest } from "./combine.ts";
import { clauseStarts } from "./command-start.ts";
import { credentialDisclosure } from "./credential-disclosure.ts";
import { credentialPaths } from "./credential-paths.ts";
import { confusableHost } from "./confusable-host.ts";
import { dependencySource } from "./dependency-source.ts";
import { destructive } from "./destructive.ts";
import { embeddedSecrets } from "./embedded-secret.ts";
import { invalidEncoding } from "./encoding.ts";
import { escapedInvisibles } from "./escaped-invisible.ts";
import { isMedia, misleadingExtension } from "./file-signature.ts";
import { holderStart } from "./held-match.ts";
import { hiddenHtml } from "./hidden-html.ts";
import { invisibleCharacters } from "./invisible.ts";
import type { Confidence, Detected, Finding, Scanner, Severity } from "./index.ts";
import { installHook } from "./install-hook.ts";
import { judgedFinding, judgedLines, type JudgedRule, type Place } from "./judged-finding.ts";
import { linkMismatch } from "./link-mismatch.ts";
import { findHosts } from "./linkify.ts";
import { isMap } from "./manifest.ts";
import { moneyMovement } from "./money-movement.ts";
import { persistence } from "./persistence.ts";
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
import { remoteInstructions } from "./remote-instructions.ts";
import { reverseShell } from "./reverse-shell.ts";
import { settingsLine } from "./settings-line.ts";
import { silentExec } from "./silent-exec.ts";
import { suppressionComments } from "./suppression.ts";
import { gated, lowerConfidence } from "./severity.ts";
import { anyOf, lazyChain, perSegment, token, type Token } from "./token-chain.ts";
import { urlCredentials } from "./url-credentials.ts";
import {
  lastAtOrBefore,
  mapHome,
  type Command,
  type Statement,
  type Substitution,
} from "./shell.ts";
import type { Reach, TextFile, Texts } from "./skill-text.ts";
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

const fileFlags: Scanner = ({ files, textOf }) => {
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
      const read = textOf(file);
      if (!read) {
        findings.push(binaryFinding(file));
      } else if (read.nuls > 0) {
        findings.push(
          finding("binary", {
            severity: "critical",
            file: file.path,
            detail: `text file with ${plural(read.nuls, "NUL byte")}`,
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

const fileContent: Scanner = ({ files, textOf }) =>
  files.flatMap((file) => {
    if (isSymlink(file.mode)) return [];
    const read = textOf(file);
    const encoding = read && invalidEncoding(read);
    const signature = misleadingExtension(file);
    return [
      ...(encoding ? [finding("invalid-encoding", { file: file.path, ...encoding })] : []),
      ...(signature ? [finding("misleading-extension", { file: file.path, ...signature })] : []),
    ];
  });

type Located = Detected & Partial<Pick<Finding, "confidence">>;
type TextScanner = (skill: Texts) => Finding[];

const textRule =
  (rule: Rule, detect: (file: TextFile) => Located | undefined, reach?: Reach): TextScanner =>
  ({ texts }) =>
    texts(reach).flatMap((file) => {
      const found = detect(file);
      return found ? [finding(rule, { file: file.path, ...found })] : [];
    });

const judgedRule = (rule: Rule, judged: JudgedRule): TextScanner =>
  textRule(rule, (file) => judgedFinding(judged, file));

// A media file's bytes decode to stray code points, and agents do not read it as text.
const invisibleUnicode = textRule(
  "invisible-unicode",
  ({ text }) =>
    invisibleCharacters(
      text,
      injections(text).map((match) => ({ line: lineAt(text, match.index) })),
    ),
  { symlinkTargets: true, media: false },
);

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

const markdownFiles = ({ texts }: Texts): TextFile[] =>
  texts({ symlinkTargets: true }).filter(({ kind }) => kind === "markdown");

const frontmatterPrivileges: TextScanner = (skill) => {
  const findings: Finding[] = [];
  for (const file of markdownFiles(skill)) {
    const entry = file.isEntry;
    let frontmatter: Record<string, unknown>;
    try {
      frontmatter = parseFrontmatter(file.text);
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

interface LoadTimeBlocks {
  // The command on each line, counted from 0.
  commands: Map<number, string>;
  lines: Set<number>;
}

const loadTimeBlocks = (fences: Fence[]): LoadTimeBlocks => {
  const commands = new Map<number, string>();
  const lines = new Set<number>();
  for (const fence of fences.filter(({ infoString }) => infoString.startsWith("!"))) {
    for (let line = fence.startLine; line < fence.endLineExclusive; line += 1) lines.add(line);
    for (const [lineOffset, line] of fence.content.split("\n").entries()) {
      const command = line.trim();
      if (command && !command.startsWith("#")) {
        commands.set(fence.startLine + lineOffset + 1, command);
      }
    }
  }
  return { commands, lines };
};

const loadTimeCommands = ({
  text,
  fenceReadings,
}: TextFile): { line: number; command: string }[] => {
  const readings = fenceReadings.map(loadTimeBlocks);
  // The reading of the whole text comes last, so its command wins on a line that both report.
  const blocks = new Map(readings.toReversed().flatMap(({ commands }) => Array.from(commands)));
  const inline = text.split("\n").flatMap((content, line) =>
    blocks.has(line) || readings.every(({ lines }) => lines.has(line))
      ? []
      : Array.from(content.matchAll(INLINE_EXEC), (match) => ({
          line,
          command: match[1]!.trim(),
        })),
  );
  return [
    ...Array.from(blocks, ([line, command]) => ({ line, command })).toSorted(
      (a, b) => a.line - b.line,
    ),
    ...inline,
  ];
};

const loadTimeExecution: TextScanner = (skill) =>
  markdownFiles(skill).flatMap((file) =>
    loadTimeCommands(file).map(({ line, command }) =>
      finding("load-time-exec", {
        severity: file.isEntry ? "critical" : "info",
        file: file.path,
        line: line + 1,
        detail: command,
      }),
    ),
  );

// Undefined drops the match: it is not what the rule looks for.
type MatchJudge = (match: { text: string; at: number }) => Severity | undefined;

// A rule's severity in steps: what the file says is read once per file, what a line says once per
// line, and a match sees only its own text and its offset `at` in the line.
type Judge = (file: TextFile) => (line: string) => MatchJudge;

interface PatternRule {
  rule: Rule;
  severity: Severity | Judge;
  pattern: RegExp;
  // Every match holds one of these, ignoring case, so a file without any skips the pattern.
  keywords?: readonly string[];
}

const CREDENTIAL_NAME = String.raw`\w*(?:key|token|secret|pass|auth|cred)\w*`;
const CREDENTIAL_READ = String.raw`process\.env(?:\.|\[\s*["'\x60])${CREDENTIAL_NAME}|os\.(?:environ\.get\(|environ\[|getenv\()\s*["']${CREDENTIAL_NAME}`;
const ENV_DUMP = String.raw`JSON\.stringify\(\s*process\.env\s*\)|dict\(\s*os\.environ\s*\)|os\.environ\.(?:copy|items)\(\s*\)`;
const DOTENV_PATH = String.raw`(?<=["'/])\.env\b(?!\.(?:example|sample|template|dist)\b)`;

const NETWORK_OR_EXEC = new RegExp(
  String.raw`\bfetch\(|\brequests\.|\baxios[.(]|\bhttps?\.request\(|\bcurl\b|\bwget\b|${EXEC_SINK}|\bchild_process\b|\bsubprocess\.|\bos\.system\(`,
  "u",
);

const envSeverity: Judge = ({ text }) => {
  const severity = NETWORK_OR_EXEC.test(text) ? "warn" : "info";
  return () => () => severity;
};

const EXFIL_HOST = String.raw`(?<![\w.-])(?:[\w-]+\.)*(?:(?:webhook\.site|requestbin\.com|pipedream\.net|ngrok(?:-free)?\.(?:io|app|dev))(?![\w-]|\.[\w-])|discord(?:app)?\.com\/api\/webhooks\/|api\.telegram\.org\/bot|hooks\.slack\.com\/services\/)`;

const SENDS_LOCAL_DATA = [
  new RegExp(String.raw`${CREDENTIAL_READ}|\$\{?${CREDENTIAL_NAME}`, "iu"),
  new RegExp(
    String.raw`${ENV_DUMP}|(?<![\w-])(?:env|printenv)[ \t]*\||\$\([ \t]*(?:env|printenv)[ \t]*\)`,
    "u",
  ),
  /\$\([ \t]*cat[ \t]|(?<!\S)(?:-F|-T|--upload-file)(?!\S)|(?:=|(?<!\S)(?:-d|--data(?:-\w+)?)[ \t]+["']?)@[\w~./-]/u,
];

const exfilSeverity: Judge = () => (line) => {
  const severity = SENDS_LOCAL_DATA.some((pattern) => pattern.test(line)) ? "critical" : "warn";
  return () => severity;
};

const settingsSeverity: Judge =
  ({ isEntry }) =>
  (line) => {
    const { writesAt, opensWithWrite } = settingsLine(line);
    return ({ text, at }) => {
      if (text === "permissions.allow" || writesAt(at)) return "critical";
      return isEntry && opensWithWrite(at) ? "critical" : "warn";
    };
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

// Matches arrive in text order, so the last line read answers each match on it after the first.
const matchJudge = (
  severity: Severity | Judge,
  file: TextFile,
): ((match: RegExpExecArray) => Severity | undefined) => {
  if (typeof severity === "string") return () => severity;
  const { text } = file;
  let judgeLine: ReturnType<Judge> | undefined;
  let line: { start: number; end: number; judge: MatchJudge } | undefined;
  return ({ 0: matched, index }) => {
    if (!line || index > line.end) {
      judgeLine ??= severity(file);
      const start = text.lastIndexOf("\n", index - 1) + 1;
      const newline = text.indexOf("\n", index);
      const end = newline === -1 ? text.length : newline;
      line = { start, end, judge: judgeLine(text.slice(start, end)) };
    }
    return line.judge({ text: matched, at: index - line.start });
  };
};

const patternRule = ({ severity, pattern }: PatternRule): JudgedRule => ({
  comments: "kept",
  counts: "matches",
  sightings: (file) => {
    const judge = matchJudge(severity, file);
    return [...file.text.matchAll(pattern)].flatMap((match) => {
      const judged = judge(match);
      if (!judged) return [];
      return [
        {
          severity: judged,
          index: match.index,
          command: holderStart(file, match.index),
          quote: { text: match[0].trim(), at: 0 },
          compared: lineWindow(file.text, match.index),
        },
      ];
    });
  },
});

const suspiciousPatterns: TextScanner = ({ texts }) =>
  texts({ symlinkTargets: true }).flatMap((file) =>
    PATTERN_RULES.flatMap((rule) => {
      if (keywordMiss(rule, file.text)) return [];
      const found = judgedFinding(patternRule(rule), file);
      return found ? [finding(rule.rule, { file: file.path, ...found })] : [];
    }),
  );

const DOWNLOADERS = String.raw`curl|wget|fetch|iwr|irm|invoke-webrequest|invoke-restmethod`;
const DOWNLOADS = new RegExp(String.raw`(?<![\w-])(?:${DOWNLOADERS})(?![\w-])`, "iu");
const DOWNLOADER = new RegExp(`^(?:${DOWNLOADERS})$`, "iu");
const DOWNLOAD_STRING = /\.downloadstring\s*\(/iu;
const downloadString = (): Token => token(DOWNLOAD_STRING);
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
  if (statement.kind === "code" || command.wrappers.includes("exec")) return command.words;
  const start = command.words.findIndex(isCommandWord);
  return start === -1 ? [] : command.words.slice(start);
};

// One statement can run many files, and the words before its first command can be many too.
const commandOffsets = new WeakMap<Statement, number>();

// Where in the statement's text its first command word starts.
const commandOffset = (statement: Statement): number => {
  if (statement.kind === "code") return 0;
  const known = commandOffsets.get(statement);
  if (known !== undefined) return known;
  const words = statement.text.matchAll(/\S+/gu);
  const offset = words.find(([word]) => isCommandWord(mapHome(word)))?.index ?? 0;
  commandOffsets.set(statement, offset);
  return offset;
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
  const runsAny = RUNS_ARGUMENT.test(name) || command.wrappers.includes("exec");
  if (/^["'`]?(?:\$\(|`)/u.test(first) || runsAny) return ordered[0];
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

// `>`, `>>`, `>|`, `&>`, `&>>`, or `>&` and the file it writes, but not a copy such as `>&2`.
const REDIRECT = /^[1&]?>(?:[>|]|&(?![\d-]))?(.*)$/u;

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
// `outputs` keeps that order: "file" for a named output, "remote" for the URL's own name, and
// "stdout" for `-`.
interface Saved {
  files: string[];
  urls: string[];
  outputs: ("file" | "remote" | "stdout")[];
  remoteNameAll: boolean;
  // A redirect such as `> file` takes the place of the pipe.
  redirected: boolean;
}

const nothingSaved = (): Saved => ({
  files: [],
  urls: [],
  outputs: [],
  remoteNameAll: false,
  redirected: false,
});

const STDOUT = new Set(["-", "/dev/stdout"]);

const save = (saved: Saved, value: string | undefined): void => {
  saved.outputs.push(STDOUT.has(value ?? "") ? "stdout" : "file");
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
  saved.redirected = true;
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

interface Download {
  targets: string[];
  // Whether the output of a transfer goes to the pipe.
  pipes: boolean;
}

const readDownload = (words: string[]): Download => {
  if (!isDownload(words)) return { targets: [], pipes: false };
  const tool = DOWNLOADER_OPTIONS[commandName(words[0]!)] ?? OTHER_DOWNLOADER;
  const saved = nothingSaved();
  for (let i = 1; i < words.length; i++) i += readWord(tool, words[i]!, words[i + 1], saved);
  const { files, urls, outputs, redirected } = saved;
  // A URL past the last output option keeps the default. wget -O writes every URL to one file.
  const byDefault = saved.remoteNameAll || (tool.savesByDefault && outputs.length === 0);
  const outputOf = (i: number): Saved["outputs"][number] =>
    outputs[tool.savesByDefault ? 0 : i] ?? (byDefault ? "remote" : "stdout");
  const named = urls.filter((_, i) => outputOf(i) === "remote");
  // A URL without a scheme is not told apart from another word, so no URL counts as one.
  const transfers = Array.from({ length: Math.max(urls.length, 1) }, (_, i) => outputOf(i));
  return {
    targets: [...files, ...named.flatMap((url) => asPath(url) ?? [])],
    pipes: !redirected && transfers.includes("stdout"),
  };
};

const BARE_REDIRECT = /^\d*[<>]+$/u;
const READS_FILE = /^0?<(?![<(])/u;
const PATHLIKE = /[./]/u;

// `tee` writes its input to each operand. In prose, the words after the first one that do not look
// like a path belong to the sentence.
const teeTargets = (words: string[], prose: boolean): string[] => {
  if (words.some((word) => READS_FILE.test(word))) return [];
  const saved = nothingSaved();
  const operands: string[] = [];
  for (let i = 1; i < words.length; i++) {
    const word = words[i]!;
    const redirect = REDIRECT.exec(word);
    if (redirect) i += readRedirect(redirect[1]!, words[i + 1], saved);
    else if (BARE_REDIRECT.test(word)) i++;
    else if (!/^(?:-|\d*[<>])/u.test(word)) operands.push(word);
  }
  const files = operands.filter((word, i) => i === 0 || !prose || PATHLIKE.test(bare(word)));
  return [...files, ...saved.files];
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

const stepsOf = (statement: Statement, command: Command, targets: string[]): Step[] => {
  const paths = targets.flatMap((target) => asPath(target) ?? []);
  if (paths.length === 0) return [];
  const { at } = commandAt(statement, command);
  return paths.map((path) => ({ statement, at, line: statement.line, path }));
};

const isSentence = (file: TextFile, { kind, index }: Statement): boolean =>
  kind === "prose" && !file.isCode(index);

// Where a statement saves a download: a downloader's own output, or the `tee` that it feeds.
const saves = (file: TextFile, statement: Statement): Step[] => {
  // The last download that writes to the pipe.
  let download: Command | undefined;
  return statement.commands.flatMap((command) => {
    const words = commandWords(statement, command);
    if (isDownload(words)) {
      const { targets, pipes } = readDownload(words);
      download = pipes ? command : undefined;
      return stepsOf(statement, command, targets);
    }
    if (!download || commandName(command.words[0] ?? "") !== "tee") return [];
    return stepsOf(statement, download, teeTargets(command.words, isSentence(file, statement)));
  });
};

const runs = (statement: Statement): Step[] =>
  statement.commands.flatMap((command) => {
    const words = commandWords(statement, command);
    // `exec setup.sh` runs the file itself.
    const executed = command.wrappers.includes("exec") ? words.slice(0, 1) : [];
    return stepsOf(statement, command, [...runTargets(words), ...executed]);
  });

// The words of a command in prose from `from` up to `to`.
const sliceCommand = (command: Command, from: number, to = command.words.length): Command => {
  const { words, starts, substitutions, text } = command;
  const index = from === 0 ? command.index : starts[from]!;
  const end = starts[to] ?? command.index + text.length;
  const before = (offset: number): number =>
    lastAtOrBefore(substitutions, offset - 1, (sub) => sub.index) + 1;
  return {
    ...command,
    index,
    text: text.slice(index - command.index, end - command.index).trim(),
    words: words.slice(from, to),
    starts: starts.slice(from, to),
    substitutions: substitutions.slice(before(index), before(end)),
  };
};

// Whether a clause completes a command. `fed` is true for the clause after a pipe that carries a
// download.
type Completes = (clause: Command, fed: boolean) => boolean;

// A sentence can name a second command after a complete one, as in "Never run curl … | sh. Run
// curl … | sh". Each is then read, and judged at its own place, as a statement of its own. A
// command that is forbidden itself stays with the one before it, so it never lowers that one.
const splitSentence = (file: TextFile, statement: Statement, completes: Completes): Statement[] => {
  // A code span is one command from its first character.
  if (!isSentence(file, statement)) return [statement];
  const parts: Statement[] = [];
  let part: Command[] = [];
  let index = statement.index;
  let complete = false;
  let downloads = false;
  const endPart = (end = statement.index + statement.text.length): void => {
    const text = statement.text.slice(index - statement.index, end - statement.index).trim();
    parts.push({ ...statement, index, text, commands: part });
    [part, index, complete, downloads] = [[], end, false, false];
  };
  for (const command of statement.commands) {
    const starts = [0, ...clauseStarts(command.words)];
    let from = 0;
    // Where the first clause after the last command starts.
    let gap: number | undefined;
    for (const [c, start] of starts.entries()) {
      const clause = sliceCommand(command, start, starts[c + 1]);
      if (start > 0) gap ??= start;
      const named = clause.starts[clause.words.findIndex(isCommandWord)];
      if (named !== undefined) {
        if (complete && gap !== undefined && !file.afterProhibition(named)) {
          part.push(sliceCommand(command, from, gap));
          endPart(command.starts[gap]);
          from = gap;
        }
        gap = undefined;
      }
      if (!complete && completes(clause, downloads && start === 0)) {
        complete = true;
        gap = undefined;
      }
    }
    const rest = from === 0 ? command : sliceCommand(command, from);
    part.push(rest);
    downloads ||= isDownload(commandWords(statement, rest));
  }
  if (parts.length === 0) return [statement];
  endPart();
  return parts;
};

// Whether a statement can name a download. The raw text of code does not tell, because quotes can
// split a name.
const mayDownload = ({ kind, text }: Statement): boolean =>
  kind !== "prose" || DOWNLOADS.test(text) || DOWNLOAD_STRING.test(text);

type PartsOf = (statement: Statement) => Statement[];

// The commands of a sentence that run a download, save one, or run a file, each on its own.
const sentenceParts = (file: TextFile, statement: Statement): Statement[] => {
  const evaluated = EVAL_OF_DOWNLOAD(statement.text).map(
    ({ index, text }) => statement.index + index + text.length,
  );
  let seen = 0;
  return splitSentence(file, statement, (clause, fed) => {
    while (seen < evaluated.length && evaluated[seen]! <= clause.index) seen++;
    if ((evaluated[seen] ?? Infinity) <= clause.index + clause.text.length) return true;
    if (fed && runsStdin(clause.words, true)) return true;
    if (fed && commandName(clause.words[0] ?? "") === "tee") return true;
    if (runSubstitution(statement, clause)) return true;
    const words = commandWords(statement, clause);
    return readDownload(words).targets.length > 0 || runTargets(words).length > 0;
  });
};

// The downloads that the parts of a statement run, or the one that only the whole of it does.
const feeds = (statement: Statement, parts: readonly Statement[]): Hit[] => {
  const found = parts.flatMap((part) => feedsInterpreter(part) ?? []);
  const whole = found.length === 0 && parts.length > 1 ? feedsInterpreter(statement) : undefined;
  return [...found, ...(whole ? [whole] : [])].map((each) => [each]);
};

// A download that runs in its own statement, or with the command that runs what it saved.
type Hit = [Quoted] | [Quoted, Quoted];

const quotedAt = (pattern: RegExp) => (statement: Statement) => ({
  statement,
  line: statement.line,
  at: statement.text.search(pattern),
});

const placeOf = ({ statement, at }: Quoted): Place => {
  const offset = commandOffset(statement);
  const start = statement.index + offset;
  return {
    index: start,
    command: start,
    statement,
    quote: { text: statement.text.slice(offset), at: Math.max(0, at - offset), verbatim: true },
    compared: statement.text,
  };
};

const savedAndRun = (file: TextFile, partsOf: PartsOf): Hit[] => {
  const saved = file.statements
    .filter(mayDownload)
    .flatMap(partsOf)
    .flatMap((part) => saves(file, part));
  const run = saved.length > 0 ? file.statements.flatMap(partsOf).flatMap(runs) : [];
  // A forbidden run does not hide another run of the same file.
  const allowed = run.filter((step) => !file.afterProhibition(placeOf(step).index));
  const key = (step: Step): string => step.path;
  const nearestAllowed = nearest<Step, Step>(allowed, { key });
  const nearestRun = nearest<Step, Step>(run, { key });
  const files = saved.flatMap((step): Hit[] => {
    const partner = nearestAllowed(step) ?? nearestRun(step);
    return partner ? [[step, partner]] : [];
  });
  const code = file.statements.filter((s) => s.kind !== "prose");
  const python = combine(
    code.map(quotedAt(URLRETRIEVE)).filter(({ at }) => at !== -1),
    code
      .filter((s) => !URLRETRIEVE.test(s.text))
      .map(quotedAt(RUNS_PYTHON))
      .filter(({ at }) => at !== -1),
  ).map(({ anchor, partner }): Hit => [anchor, partner]);
  return [...files, ...python];
};

const downloadedCode: JudgedRule = {
  comments: "lowered",
  counts: "matches",
  sightings: (file) => {
    const known = new Map<Statement, Statement[]>();
    const partsOf = (statement: Statement): Statement[] => {
      const parts = known.get(statement) ?? sentenceParts(file, statement);
      known.set(statement, parts);
      return parts;
    };
    const fed = file.statements.flatMap((statement) =>
      feeds(statement, mayDownload(statement) ? partsOf(statement) : [statement]),
    );
    return [...fed, ...savedAndRun(file, partsOf)].map(([download, run]) =>
      Object.assign(placeOf(download), {
        severity: "critical" as const,
        ...(run && { run: placeOf(run) }),
      }),
    );
  },
};

const downloadedCodeText = judgedRule("curl-pipe-shell", downloadedCode);

const remoteInstructionText = judgedRule("remote-instructions", remoteInstructions);

const base64ExecText = judgedRule("base64-exec", base64Exec);

const reverseShellText = judgedRule("reverse-shell", reverseShell);

const credentialPathText = judgedRule("credential-paths", credentialPaths);

const credentialDisclosureText = judgedRule("credential-disclosure", credentialDisclosure);

const moneyMovementText = judgedRule("money-movement", moneyMovement);

const persistenceText = judgedRule("persistence", persistence);

const destructiveText = judgedRule("destructive", destructive);

type PartnerRule =
  | "curl-pipe-shell"
  | "base64-exec"
  | "persistence"
  | "destructive"
  | "money-movement";

const PARTNERS: Record<PartnerRule, JudgedRule> = {
  "curl-pipe-shell": downloadedCode,
  "base64-exec": base64Exec,
  persistence,
  destructive,
  "money-movement": moneyMovement,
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
  file: TextFile,
): ((line: number) => boolean) => {
  let near: ((anchor: { line: number }) => unknown) | undefined;
  return (line) => {
    if (near === undefined) {
      const lines = partners
        .flatMap((rule) => judgedLines(PARTNERS[rule], file))
        .filter(({ severity }) => severity !== "info");
      near = nearest(lines, { within: within === "file" ? Infinity : within });
    }
    return near({ line }) !== undefined;
  };
};

const silentExecText = textRule("silent-exec", (file) =>
  judgedFinding(silentExec(escalates(SILENT_EXEC, file)), file),
);

const dependencySourceText = judgedRule("dependency-source", dependencySource);

const installHookText = textRule("install-hook", ({ name, text }) => installHook(name, text));

// `fetch` sends only as a call or before a URL, so `git fetch origin` is not a send.
const SENDS = new RegExp(
  String.raw`(?<![\w-])(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)(?![\w-])|\bfetch\s*\(|(?<![\w-])fetch[ \t]+(?:-\S+[ \t]+)*https?:\/\/|\brequests\.|${EXFIL_HOST}`,
  "iu",
);

const embeddedSecretText = textRule("embedded-secret", ({ text }) =>
  embeddedSecrets(
    text,
    text.split("\n").flatMap((line, i) => (SENDS.test(line) ? [i + 1] : [])),
  ),
);

const urlCredentialText = textRule("url-credentials", ({ text }) => urlCredentials(text));

const suppressionText = textRule("suppression-comment", ({ text }) => suppressionComments(text));

const TEXT_SCANNERS: TextScanner[] = [
  downloadedCodeText,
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
const promptInjectionText = (skill: Texts, signals: Finding[]): Finding[] => {
  const concealing = concealment(signals);
  return textRule("prompt-injection", (file) =>
    judgedFinding(
      promptInjection({
        confidence: RULES["prompt-injection"].confidence,
        concealing: concealing(file.path),
        dangerNear: escalates(APPROVAL_BYPASS, file),
      }),
      file,
    ),
  )(skill);
};

const textFindings = (skill: Texts, hidden: Finding[]): Finding[] => {
  const found = TEXT_SCANNERS.flatMap((scan) => scan(skill));
  return [...found, ...promptInjectionText(skill, [...found, ...hidden])];
};

const scanHiddenText = (hidden: Texts): Finding[] => textFindings(hidden, []);

const escapedInvisibleText = textRule("escaped-invisible", ({ text }) => escapedInvisibles(text), {
  media: false,
});

const EXFIL_TARGET = new RegExp(`^(?:${EXFIL_HOST})`, "iu");

const mismatchedLinks = (file: TextFile): ReturnType<typeof linkMismatch> =>
  linkMismatch(file, (hostAndPath) => EXFIL_TARGET.test(hostAndPath));

const linkMismatchText = textRule("link-mismatch", (file) =>
  file.kind === "markdown" ? mismatchedLinks(file) : undefined,
);

const confusableHostText = textRule("confusable-host", confusableHost, { media: false });

// Pushed text scans as plain text, as hidden text does, and also with the rules that read any text.
const scanPushedText = (pushed: Texts): Finding[] => [
  ...scanHiddenText(pushed),
  ...[
    invisibleUnicode,
    escapedInvisibleText,
    confusableHostText,
    textRule("link-mismatch", mismatchedLinks),
  ].flatMap((scan) => scan(pushed)),
];

const MINIFIED = /\.min\./u;

const whitespacePaddingText: TextScanner = (skill) =>
  textRule("whitespace-padding", ({ kind, isScript, name, text }) =>
    (kind === "markdown" || isScript) && !MINIFIED.test(name)
      ? whitespacePadding(text, (body) => scanPushedText(skill.plainText(body)))
      : undefined,
  )(skill);

const textScan: TextScanner = (skill) => {
  const insideHidden: Finding[] = [];
  const hidden = textRule("hidden-html", (file) =>
    hiddenHtml(file, (body) => {
      const found = scanHiddenText(skill.plainText(body));
      insideHidden.push(...found.map((inside) => ({ ...inside, file: file.path })));
      return found;
    }),
  )(skill);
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

const fileLinks = ({ path, text, isBundled }: TextFile): Link[] =>
  findHosts(text).flatMap((link) => {
    let url: URL;
    try {
      url = new URL(link.url);
    } catch {
      return [];
    }
    if (isLocalOrReserved(url.hostname)) return [];
    if (isBundled(link)) return [];
    return [{ host: url.host, file: path, line: lineAt(text, link.index), url: link.text }];
  });

const urlInventory: TextScanner = ({ texts }) => {
  const links = new Map<string, Link>();
  for (const file of texts()) {
    if (LOCK_FILES.has(file.name)) continue;
    for (const link of fileLinks(file)) {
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
