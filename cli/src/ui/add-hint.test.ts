import { expect, test } from "bun:test";
import { parseArgs } from "node:util";
import { cac, type CAC } from "cac";
import { parseWords } from "../core/command-line.ts";
import { parseAgentFlag } from "../core/install/agents.ts";
import { isValidSkillName } from "../core/skill/name.ts";
import { RetypeError } from "../core/usage.ts";
import { retypeMessage, skillOptionMessage, type TypedAdd } from "./add-hint.ts";

const addCli = (): CAC => {
  const cli = cac("nik");
  cli
    .command("add <coordinate> [...skills]", "Add skills")
    .option("-g, --global", "Use global scope")
    .option("-p, --project", "Use project scope")
    .option("-a, --all", "Select all skills")
    .option("--list", "Only list the skills")
    .option("-y, --yes", "Skip confirmations")
    .option("--dangerous-skip-critical-approval", "Skip approval")
    .option("--verbose", "List every file")
    .option("--agent <id>", "Agents")
    .option("--copy", "Copy")
    .option("--path <directory>", "Directory")
    .option("--min-release-age <days>", "Days");
  return cli;
};

const typedAdd = (...words: string[]): TypedAdd => {
  const cli = addCli();
  parseWords(cli, ["add", ...words]);
  const { options } = cli.matchedCommand!;
  return { words: ["add", ...words], source: cli.args[0], options };
};

const hint = (...words: string[]): string => skillOptionMessage("--skill", typedAdd(...words));

const commandIn = (message: string): string | undefined =>
  /^ {2}(nik add .*)$/mu.exec(message)?.[1]!.replace(/^nik add owner\/repo <skill>$/u, "") ||
  undefined;

const command = (...words: string[]): string | undefined => commandIn(hint(...words));

const FORM = [
  "nik has no `--skill`. Name the skill after the repository:",
  "  nik add owner/repo <skill>",
  "Run `nik add owner/repo --list` to see the skill names.",
].join("\n");

test("--skill names the command to type, with the names and flags as typed", () => {
  expect(hint("mattpocock/skills", "--skill", "tdd")).toBe(
    "nik has no `--skill`. Name the skill after the repository:\n  nik add mattpocock/skills tdd",
  );
  expect(hint("o/r", "--skill=a", "-s", "b", "c", "-gy")).toBe(
    "nik has no `--skill`. Name the skills after the repository:\n  nik add o/r a b c -g -y",
  );
  expect(command("o/r", "pdf", "--skill", "tdd")).toBe("nik add o/r pdf tdd");
  for (const name of ["001", "1e3", "true", "false", "0x10"]) {
    expect(command("o/r", `--skill=${name}`)).toBe(`nik add o/r ${name}`);
    expect(command("o/r", "--skill", name)).toBe(`nik add o/r ${name}`);
  }
});

test("--skill '*' names --all", () => {
  const every = "nik has no `--skill`. Use `--all` for every skill:\n  nik add o/r --all";
  expect(hint("o/r", "--skill", "*")).toBe(every);
  expect(hint("o/r", "--skill=*", "-p", "-a", "claude-code")).toBe(`${every} -p --agent claude`);
});

test("the source is the word that no option takes, never a guess from its spelling", () => {
  expect(command("--skill=skills/tdd", "o/r")).toBe("nik add o/r skills/tdd");
  expect(command("--skill", "skills/tdd", "-p", "o/r")).toBe("nik add o/r skills/tdd -p");
  expect(command("o/r", "--skill", "it's/tdd")).toBe("nik add o/r 'it'\\''s/tdd'");
  expect(hint("--skill", "skills/tdd", "o/r")).toBe(FORM);
  expect(hint("--skill", "tdd", "o/r")).toBe(FORM);
  expect(hint("o/r", "a/b", "--skill", "tdd")).toBe(FORM);
  expect(hint("--skill", "tdd")).toBe(FORM);
  expect(hint("o/r", "--skill")).toBe(FORM);
});

test("every word after an agent option is an agent, by nik's name for it", () => {
  expect(command("o/r", "--skill", "tdd", "--agent", "opencode", "codex", "-py")).toBe(
    "nik add o/r tdd -p -y --agent opencode --agent codex",
  );
  expect(command("o/r", "-a", "claude-code", "cursor", "-s", "tdd")).toBe(
    "nik add o/r tdd --agent claude --agent cursor",
  );
  for (const [typed, named] of [
    ["claude-code", "claude"],
    ["gemini-cli", "gemini"],
    ["github-copilot", "copilot"],
    ["kiro-cli", "kiro"],
    ["qwen-code", "qwen"],
    ["universal", "universal"],
    ["trae", "trae"],
  ]) {
    expect(command("o/r", "--skill", "tdd", "-a", typed!)).toBe(`nik add o/r tdd --agent ${named}`);
  }
  expect(command("o/r", "--skill", "tdd", "-a", "claude-code", "claude")).toBe(
    "nik add o/r tdd --agent claude",
  );
  expect(hint("o/r", "--skill", "tdd", "-a", "goose")).toBe(FORM);
  expect(hint("o/r", "--skill", "tdd", "--agent", "*")).toBe(FORM);
  expect(hint("o/r", "--skill", "tdd", "-a", "claude-code", "pdf")).toBe(FORM);
  expect(hint("o/r", "--skill", "tdd", "-a")).toBe(FORM);
});

test("a flag value that starts with a dash keeps its equals sign", () => {
  expect(command("o/r", "-s", "tdd", "--copy", "--path=-custom")).toBe(
    "nik add o/r tdd --copy --path=-custom",
  );
  expect(command("o/r", "-s", "tdd", "--copy", "--path", "my dir")).toBe(
    "nik add o/r tdd --copy --path 'my dir'",
  );
});

test("no command is printed that nik would refuse or read in another way", () => {
  for (const words of [
    ["o/r", "--skill", "tdd", "--all"],
    ["o/r", "--skill", "tdd", "--list"],
    ["o/r", "--skill", "*", "--list"],
    ["o/r", "--skill", "tdd", "--full-depth"],
    ["o/r", "--skill", "tdd", "--exclude", "pdf"],
    ["o/r", "--skill", "tdd", "-g", "-p"],
    ["o/r", "--skill", "tdd", "--path", "x"],
    ["o/r", "--skill", "tdd", "--copy", "--path", "x", "-a", "codex"],
    ["o/r", "--skill", "Convex Best Practices"],
    ["o/r", "--skill", "core-*"],
    ["o/r", "--skill", "skills/core-*"],
    ["o/r", "--skill=-tdd"],
    ["o/r", "--skill", "a\u001b[31m/b"],
    ["o/r/pdf", "--skill", "tdd"],
    ["example.com/o/r", "--skill", "tdd"],
    ["example.com", "--skill", "tdd"],
    ["tdd", "--skill", "pdf"],
    ["o/r#main", "--skill", "tdd"],
  ]) {
    expect(hint(...words)).toBe(FORM);
  }
});

test("a skills.sh page with --skill names the repository at once", () => {
  expect(command("https://skills.sh/mattpocock/skills", "--skill", "tdd", "-p")).toBe(
    "nik add mattpocock/skills tdd -p",
  );
  expect(command("https://skills.sh/mattpocock/skills/tdd", "--skill", "tdd")).toBe(
    "nik add mattpocock/skills tdd",
  );
});

test("a URL that holds a secret is never repeated, and the message says what to replace", () => {
  for (const [url, remedy] of [
    [
      "https://user:FAKE@github.com/o/r",
      "Remove the credentials from the URL.\nUse SSH or a git credential helper.",
    ],
    [
      "https://FAKE@github.com/o/r",
      "Remove the credentials from the URL.\nUse SSH or a git credential helper.",
    ],
    ["ssh://git:FAKE@github.com/o/r", "Remove the password from the URL.\nUse an SSH key."],
  ]) {
    for (const skill of ["tdd", "*"])
      expect(hint(url!, "--skill", skill)).toBe(`${FORM}\n${remedy}`);
  }
  for (const words of [
    ["https://git.example.com/o/r?token=FAKE", "--skill", "tdd"],
    ["--skill", "tdd", "https://u:FAKE@github.com/o/r"],
    ["o/r", "--skill", "https://u:FAKE@github.com/o/r"],
    ["o/r", "https://u:FAKE@github.com/o/r", "--skill", "tdd"],
    ["o/r", "--skill", "tdd", "--copy", "--path", "https://u:FAKE@github.com/o"],
  ]) {
    expect(hint(...words)).toBe(FORM);
  }
});

const retype = new RetypeError("tdd looks like a skill name. Name its repository too:", {
  coordinate: "owner/repo",
  names: ["tdd"],
});

const retyped = (...words: string[]): string => retypeMessage(retype, typedAdd(...words));

test("a source in another form prints the command with the names and flags of the run", () => {
  const start = "tdd looks like a skill name. Name its repository too:\n  nik add owner/repo";
  const form = `${start} <skill>\nRun \`nik add owner/repo --list\` to see the skill names.`;
  expect(retyped("tdd")).toBe(`${start} tdd`);
  expect(retyped("tdd", "pdf", "-g")).toBe(`${start} tdd pdf -g`);
  expect(retyped("tdd", "-a", "claude-code", "-p")).toBe(`${start} tdd -p --agent claude`);
  expect(retyped("tdd", "--agent", "opencode", "codex")).toBe(
    `${start} tdd --agent opencode --agent codex`,
  );
  expect(retyped("tdd", "--copy", "--path=-custom")).toBe(`${start} tdd --copy --path=-custom`);
  for (const words of [
    ["tdd", "--all"],
    ["tdd", "--list"],
    ["--agent", "claude", "tdd"],
    ["tdd", "-a", "claude-code", "pdf"],
    // nik reads codex as the source here.
    ["--agent", "opencode", "codex", "-y", "tdd"],
  ]) {
    expect(retyped(...words)).toBe(form);
  }
});

interface Asked {
  source: string;
  skills: Set<string>;
  agents: Set<string>;
  flags: Record<string, unknown>;
}

const AGENTS_THERE: Record<string, string> = {
  "claude-code": "claude",
  claude: "claude",
  codex: "codex",
  opencode: "opencode",
};

const idsOf = (agents: string[]): Set<string> =>
  new Set(agents.length === 0 ? [] : parseAgentFlag(agents)!);

// What `npx skills` does with the words, written from src/commands/args.ts and ADD_OPTIONS of
// vercel-labs/skills 1.12.2 on Node's own parser, with nik's --path added.
const askedOfNpx = (words: string[]): Asked | undefined => {
  const { tokens } = parseArgs({
    args: words,
    strict: false,
    allowPositionals: true,
    tokens: true,
    options: {
      global: { type: "boolean", short: "g" },
      project: { type: "boolean", short: "p" },
      yes: { type: "boolean", short: "y" },
      copy: { type: "boolean" },
      agent: { type: "string", short: "a" },
      skill: { type: "string", short: "s" },
      path: { type: "string" },
    },
  });
  const plain: string[] = [];
  const lists: Record<string, string[]> = { agent: [], skill: [] };
  const flags: Record<string, unknown> = {};
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at]!;
    if (token.kind === "positional") plain.push(token.value);
    if (token.kind !== "option") continue;
    const list = lists[token.name];
    const value = token.rawName.startsWith("--") ? token.value : token.value?.replace(/^=/u, "");
    if (list === undefined) {
      flags[token.name] = value ?? true;
      continue;
    }
    if (!value || (!token.inlineValue && value.startsWith("-"))) return undefined;
    list.push(value);
    while (!token.inlineValue && tokens[at + 1]?.kind === "positional") {
      const next = tokens[++at]!;
      if (next.kind === "positional") list.push(next.value);
    }
  }
  const [source, ...others] = plain;
  const agents = lists["agent"]!.map((agent) => AGENTS_THERE[agent]);
  if (source === undefined || !others.every(isValidSkillName)) return undefined;
  if (!agents.every((agent) => agent !== undefined)) return undefined;
  const skills = lists["skill"]!;
  return {
    source,
    skills: new Set(skills.includes("*") ? ["*"] : [...others, ...skills]),
    agents: idsOf(agents),
    flags,
  };
};

const askedOfNik = (words: string[]): Asked => {
  const cli = addCli();
  parseWords(cli, words);
  cli.matchedCommand!.checkUnknownOptions();
  cli.matchedCommand!.checkOptionValue();
  const { agent = [], all, ...others } = cli.options;
  const flags = Object.entries(others).filter(([name]) => name.length > 2);
  const [source, ...names] = cli.args;
  return {
    source: source!,
    skills: new Set(all ? ["*"] : names),
    agents: idsOf([agent].flat()),
    flags: Object.fromEntries(flags),
  };
};

const orders = <T>(items: T[]): T[][] =>
  items.length < 2
    ? [items]
    : items.flatMap((item, at) =>
        orders(items.filter((_, other) => other !== at)).map((rest) => [item].concat(rest)),
      );

const SOURCES = [
  "o/r",
  "./my repo",
  "https://github.com/o/r",
  "o/r@v1",
  "https://u:FAKE@h.dev/o/r",
];
const SKILLS = [
  "tdd",
  "001",
  "1e3",
  "true",
  "claude-code",
  "skills/tdd",
  "it's/a b",
  "*",
  "core-*",
  "Two Words",
  "-x",
];
const SKILL_FORMS = [
  (name: string) => ["--skill", name],
  (name: string) => [`--skill=${name}`],
  (name: string) => ["-s", name],
  (name: string) => ["-s", "pdf", name],
];
const OTHERS = [
  [],
  ["-a", "claude-code"],
  ["--agent", "opencode", "codex"],
  ["--agent=codex"],
  ["-a", "goose"],
  ["pdf"],
];
const FLAGS = [[], ["-py"], ["-g"], ["--copy", "--path=-custom"], ["--copy", "--path", "a 'b' $c"]];

const generated = (): string[][] =>
  SOURCES.flatMap((source) =>
    SKILLS.flatMap((skill) =>
      SKILL_FORMS.flatMap((form) =>
        OTHERS.flatMap((other) =>
          FLAGS.flatMap((flags) => orders([[source], form(skill), other, flags])),
        ),
      ),
    ),
  ).map((parts) => parts.flat());

// What a shell passes to nik for each pasted line.
const pasted = (lines: string[]): string[][] => {
  const script = `nik() { printf '%s\\0' "$@"; printf '\\n\\0'; }\n${lines.join("\n")}\n`;
  const { stdout, exitCode } = Bun.spawnSync(["sh"], { stdin: Buffer.from(script) });
  expect(exitCode).toBe(0);
  return stdout
    .toString()
    .split("\n\0")
    .slice(0, -1)
    .map((words) => words.split("\0").slice(0, -1));
};

test("every printed command does what the typed words ask of npx skills", () => {
  const lines = [...new Map(generated().map((words) => [words.join("\0"), words])).values()];
  const printed = lines.flatMap((words) => {
    const message = hint(...words);
    expect(message).not.toContain("FAKE");
    const line = commandIn(message);
    return line === undefined ? [] : [{ words, line }];
  });
  const read = pasted(printed.map(({ line }) => line));

  expect(printed.length).toBeGreaterThan(5000);
  expect(read).toHaveLength(printed.length);
  printed.forEach(({ words }, at) => {
    const asked = askedOfNpx(words);
    if (Bun.deepEquals(askedOfNik(read[at]!), asked)) return;
    expect({ words, does: askedOfNik(read[at]!) }).toEqual({ words, does: asked! });
  });
}, 60_000);

test("a plain line of each known form always gets a command", () => {
  for (const skill of ["tdd", "001", "skills/tdd", "*"]) {
    for (const form of SKILL_FORMS) {
      for (const flags of FLAGS) {
        const agents = flags.includes("--copy") ? [] : ["-a", "claude-code", "codex"];
        expect(command("o/r", ...form(skill), ...agents, ...flags)).toBeDefined();
      }
    }
  }
});
