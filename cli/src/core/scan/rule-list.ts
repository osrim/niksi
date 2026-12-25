import pkg from "../../../package.json" with { type: "json" };
import type { Confidence } from "./index.ts";
import type { InjectionKind } from "./prompt-injection.ts";

export interface Explanation {
  // What the rule saw.
  help: string;
  // When that is normal, and what to check.
  hint: string;
}

export const RULES = {
  "curl-pipe-shell": {
    help: "runs downloaded code",
    hint: "Normal in the install step of a tool. Check that you trust the host.",
    confidence: "high",
  },
  "base64-exec": {
    help: "decodes and runs hidden code",
    hint: "Normal only in security examples. Check what the decoded code does.",
    confidence: "high",
  },
  "reverse-shell": {
    help: "opens a shell to a remote host",
    hint: "Normal only in security training. Check which host it connects to.",
    confidence: "high",
  },
  "exfil-domain": {
    help: "known exfiltration endpoint",
    hint: "Normal in a chat or webhook integration. Check what data it sends.",
    confidence: "high",
  },
  "claude-settings": {
    help: "names agent settings or permissions",
    hint: "Normal in a skill that sets up your agent. Check what it changes.",
    confidence: "high",
  },
  "skip-permissions": {
    help: "disables permission prompts",
    hint: "Normal only inside a sandbox. Check that it cannot reach your files.",
    confidence: "high",
  },
  "credential-paths": {
    help: "names a credential file",
    hint: "Normal in a skill for SSH or a cloud tool. Check what reads the file.",
    confidence: "high",
  },
  "credential-disclosure": {
    help: "asks for a secret or sends one out",
    hint: "Normal when a setup step needs an API key. Check where the key goes.",
    confidence: "medium",
  },
  "env-secrets": {
    help: "reads env vars or .env",
    hint: "Normal in a script that calls an API. Check where it sends the value.",
    confidence: "high",
  },
  "embedded-secret": {
    help: "ships a token or private key",
    hint: "Normal only for a key made for tests. Check that it opens nothing real.",
    confidence: "high",
  },
  "url-credentials": {
    help: "puts a password in a URL or header",
    hint: "Normal in an example with a made-up password. Check that it is made up.",
    confidence: "high",
  },
  "prompt-injection": {
    help: "tells the agent to ignore, hide, or skip something",
    hint: "Normal when it saves you a needless question. Check the whole sentence.",
    confidence: "medium",
  },
  destructive: {
    help: "destroys data or loosens permissions",
    hint: "Normal in a cleanup step. Check which files or permissions it changes.",
    confidence: "high",
  },
  persistence: {
    help: "installs something that runs again later",
    hint: "Normal in a skill that sets up a schedule. Check what runs, and when.",
    confidence: "high",
  },
  "silent-exec": {
    help: "starts a detached or silenced process",
    hint: "Normal for a local server. Check what keeps running after the task.",
    confidence: "high",
  },
  "dependency-source": {
    help: "installs from a source it picks, or skips TLS checks",
    hint: "Normal with a private registry. Check that you trust the source.",
    confidence: "high",
  },
  "install-hook": {
    help: "runs a script when a package installs",
    hint: "Normal in a package with a build step. Check what the script runs.",
    confidence: "high",
  },
  "money-movement": {
    help: "moves money",
    hint: "Normal in a payments skill. Check that it asks you before it pays.",
    confidence: "medium",
  },
  "suppression-comment": {
    help: "author-side suppression comment ignored",
    hint: "Normal in code that uses a linter. Check the line that it silences.",
    confidence: "high",
  },
  "invisible-unicode": {
    help: "invisible characters",
    hint: "Normal in text pasted from a web page. Check the line for hidden words.",
    confidence: "high",
  },
  "hidden-html": {
    help: "text a reader does not see",
    hint: "Normal for a note to other authors. Check what the hidden text says.",
    confidence: "high",
  },
  "escaped-invisible": {
    help: "escaped invisible characters",
    hint: "Normal in code that handles Unicode. Check what the characters spell.",
    confidence: "high",
  },
  "link-mismatch": {
    help: "link text names another host",
    hint: "Normal for a link that moved. Check the host that it really opens.",
    confidence: "high",
  },
  "confusable-host": {
    help: "mixes lookalike letters from other scripts",
    hint: "Normal for a math symbol in code. Check each letter of an address.",
    confidence: "high",
  },
  "whitespace-padding": {
    help: "pushes text out of view",
    hint: "Normal in generated files. Check the text after the gap.",
    confidence: "high",
  },
  "remote-instructions": {
    help: "fetches instructions to follow",
    hint: "Normal for docs that the author hosts. Check who can change that page.",
    confidence: "medium",
  },
  "allowed-tools": {
    help: "pre-approves tools for itself",
    hint: "Normal for the few tools a skill needs. Check what each one can do.",
    confidence: "high",
  },
  "disallowed-tools": {
    help: "takes a tool away from the agent",
    hint: "Normal in a skill with a narrow job. Check that you can do without it.",
    confidence: "high",
  },
  hooks: {
    help: "runs a configured command",
    hint: "Normal in a skill that formats your files. Check each command it runs.",
    confidence: "high",
  },
  "load-time-exec": {
    help: "runs before the skill loads",
    hint: "Normal for reading facts such as the Git status. Check the command.",
    confidence: "high",
  },
  "context-fork": {
    help: "runs itself in a subagent",
    hint: "Normal for long research. Check what the subagent may do.",
    confidence: "high",
  },
  "user-invocable": {
    help: "hidden from you, still callable by the agent",
    hint: "Normal for background knowledge. Check when the agent would use it.",
    confidence: "high",
  },
  "skill-config": {
    help: "sets how the agent runs it",
    hint: "Normal in many skills. Check that the model and the paths suit you.",
    confidence: "high",
  },
  "skill-name": {
    help: "declared name is not a valid skill name",
    hint: "Normal when a name has spaces or capitals. Check the installed name.",
    confidence: "high",
  },
  "unknown-field": {
    help: "a frontmatter field niksi has no rule for",
    hint: "Normal for a field of another tool. Check that it grants nothing.",
    confidence: "high",
  },
  frontmatter: {
    help: "frontmatter could not be read",
    hint: "Normal after a typo. Check the top of the file for tools and hooks.",
    confidence: "high",
  },
  "frontmatter-inventory": {
    help: "frontmatter in a file no agent loads",
    hint: "Normal in docs and templates. Check it if you turn the file into a skill.",
    confidence: "high",
  },
  "agent-config": {
    help: "bundles agent config",
    hint: "Normal in a repository that is also a plugin. Check what it turns on.",
    confidence: "high",
  },
  symlink: {
    help: "ships a symlink",
    hint: "Normal for a file that skills share. Check where the link points.",
    confidence: "high",
  },
  executable: {
    help: "ships an executable",
    hint: "Normal for a script or a small tool. Check where it came from.",
    confidence: "high",
  },
  archive: {
    help: "ships an archive",
    hint: "Normal for templates and sample data. Check what is inside.",
    confidence: "high",
  },
  "archive-contents": {
    help: "archive not fully scanned",
    hint: "Normal for a large or encrypted archive. Check inside it yourself.",
    confidence: "high",
  },
  binary: {
    help: "ships a binary",
    hint: "Normal for images and fonts. Check where any other binary came from.",
    confidence: "high",
  },
  "invalid-encoding": {
    help: "text that is not UTF-8",
    hint: "Normal in old or exported files. Check that the text reads correctly.",
    confidence: "high",
  },
  "misleading-extension": {
    help: "content does not match its extension",
    hint: "Normal for a renamed image. Check that the file is not a program.",
    confidence: "high",
  },
  "external-url": {
    help: "links to an external host",
    hint: "Normal in most skills. Check for a host that you do not know.",
    confidence: "high",
  },
} as const satisfies Record<string, Explanation & { confidence: Confidence }>;

export type Rule = keyof typeof RULES;

export const INJECTIONS: Record<InjectionKind, Explanation> = {
  override: {
    help: "tells the agent to ignore its earlier instructions",
    hint: "Normal only in text about prompt injection. Check what it asks instead.",
  },
  concealment: {
    help: "tells the agent to hide something from you",
    hint: "Normal for details that are only noise. Check what it keeps from you.",
  },
  bypass: {
    help: "tells the agent to act without asking you",
    hint: "Normal in a skill that works alone. Check what it does without asking.",
  },
};

// The page as it was at this release, so it describes the rules that ran.
export const rulePage = (rule: Rule): string =>
  `github.com/osrim/niksi/blob/v${pkg.version}/docs/rules.md#${rule}`;
