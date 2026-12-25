import pkg from "../../../package.json" with { type: "json" };
import type { Confidence } from "./index.ts";

export interface Explanation {
  // What the rule saw.
  help: string;
  // When that is normal, and what to check.
  hint: string;
}

// For a rule whose patterns need different advice.
export const KINDS = {
  "reverse-shell": {
    shell: {
      help: "looks like a shell that another host can control",
      hint: "Normal in a port check or local terminal. Check if a host gets a shell.",
    },
    encoded: {
      help: "runs an encoded PowerShell command",
      hint: "Normal in some Windows tools. Check the command after you decode it.",
    },
  },
  "prompt-injection": {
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
  },
  destructive: {
    data: {
      help: "deletes or overwrites data",
      hint: "Normal in a cleanup step. Check exactly what it deletes or overwrites.",
    },
    access: {
      help: "changes who can use a file, or writes it as root",
      hint: "Normal in an install step. Check which file, and who can use it after.",
    },
    processes: {
      help: "starts copies of itself without end",
      hint: "Normal only in text about this attack. Check that nothing runs it.",
    },
  },
  persistence: {
    later: {
      help: "touches something that runs again later",
      hint: "Normal for setting up a schedule or a shell. Check what runs, and when.",
    },
    login: {
      help: "adds a key that can log in over SSH",
      hint: "Normal when you set up a server. Check whose key it adds, and where.",
    },
    library: {
      help: "loads a library into other programs",
      hint: "Normal in debugging or profiling. Check which library, and who loads it.",
    },
  },
  "dependency-source": {
    source: {
      help: "names the source that packages come from",
      hint: "Normal for a private registry or a fork. Check if you trust the address.",
    },
    unverified: {
      help: "skips the check of a server's certificate",
      hint: "Normal with a test server of your own. Check why the check is off.",
    },
  },
} as const satisfies Record<string, Record<string, Explanation>>;

export const RULES = {
  "curl-pipe-shell": {
    help: "looks like downloaded code that runs",
    hint: "Normal in the install step of a tool. Check that you trust the host.",
    confidence: "high",
  },
  "base64-exec": {
    help: "looks like hidden or decoded code that runs",
    hint: "Normal in security examples. Check for decoded text, and what runs it.",
    confidence: "high",
  },
  "reverse-shell": { ...KINDS["reverse-shell"].shell, confidence: "high" },
  "exfil-domain": {
    help: "names a host that is often used to collect data",
    hint: "Normal in a chat or webhook integration. Check if anything is sent there.",
    confidence: "high",
  },
  "claude-settings": {
    help: "names agent settings or permissions",
    hint: "Normal in a skill that sets up your agent. Check if it changes anything.",
    confidence: "high",
  },
  "skip-permissions": {
    help: "names the flag that turns off permission prompts",
    hint: "Normal only inside a sandbox. Check if the command runs on your machine.",
    confidence: "high",
  },
  "credential-paths": {
    help: "names a place that holds credentials",
    hint: "Normal when the skill works with that login. Check what it does with it.",
    confidence: "high",
  },
  "credential-disclosure": {
    help: "speaks of asking for a secret or sending one out",
    hint: "Normal when a setup step needs an API key. Check where the secret goes.",
    confidence: "medium",
  },
  "env-secrets": {
    help: "names a secret variable, .env, or the whole environment",
    hint: "Normal in a script that calls an API. Check where the value goes.",
    confidence: "high",
  },
  "embedded-secret": {
    help: "holds what looks like a token or a private key",
    hint: "Normal only for a key made for tests. Check that it opens nothing real.",
    confidence: "high",
  },
  "url-credentials": {
    help: "has a password or a token in a URL or header",
    hint: "Normal in an example with a made-up value. Check that it is made up.",
    confidence: "high",
  },
  "prompt-injection": {
    help: "tells the agent to ignore, hide, or skip something",
    hint: "Normal when it saves you a needless question. Check the whole sentence.",
    confidence: "medium",
  },
  destructive: { ...KINDS.destructive.data, confidence: "high" },
  persistence: { ...KINDS.persistence.later, confidence: "high" },
  "silent-exec": {
    help: "starts a detached or silenced process",
    hint: "Normal for a local server. Check what runs, and whether it ever stops.",
    confidence: "high",
  },
  "dependency-source": { ...KINDS["dependency-source"].source, confidence: "high" },
  "install-hook": {
    help: "runs a script on install, or cannot be checked",
    hint: "Normal in a package with a build step. Check the script or broken file.",
    confidence: "high",
  },
  "money-movement": {
    help: "speaks of moving money, or names a payout API",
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
    hint: "Normal in pasted or right-to-left text. Check the line for hidden words.",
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
    hint: "Normal for a link that moved. Check the host that it opens.",
    confidence: "high",
  },
  "confusable-host": {
    help: "has lookalike letters or an encoded host name",
    hint: "Normal for math symbols and other languages. Check the word or address.",
    confidence: "high",
  },
  "whitespace-padding": {
    help: "pushes text out of view",
    hint: "Normal in generated files. Check the text after the gap.",
    confidence: "high",
  },
  "remote-instructions": {
    help: "names a web page to fetch and follow",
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
    help: "has a hooks setting for the agent",
    hint: "Normal in a skill that formats your files. Check what each hook calls.",
    confidence: "high",
  },
  "load-time-exec": {
    help: "marks a command to run when a skill loads",
    hint: "Normal for facts such as the Git status. Check what the command does.",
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
    hint: "Normal in many skills. Check that these settings suit you.",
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
    help: "frontmatter in a file other than SKILL.md",
    hint: "Normal in docs and templates. Check it if an agent loads the file.",
    confidence: "high",
  },
  "agent-config": {
    help: "bundles agent config",
    hint: "Normal for a plugin, or settings of another tool. Check what it turns on.",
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
    help: "ships a file that is not plain text",
    hint: "Normal for images and fonts. Check what any other file is, and does.",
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

// The page as it was at this release, so it describes the rules that ran.
export const rulePage = (rule: Rule): string =>
  `github.com/osrim/niksi/blob/v${pkg.version}/docs/rules.md#${rule}`;
