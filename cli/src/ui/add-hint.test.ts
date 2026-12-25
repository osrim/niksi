import { expect, test } from "bun:test";
import { cac, type CAC } from "cac";
import { parseWords } from "../core/command-line.ts";
import { retypeFor } from "../core/source/coordinate.ts";
import { RetypeError } from "../core/usage.ts";
import { retypeMessage, skillOptionMessage } from "./add-hint.ts";

const hint = (...words: string[]): string => skillOptionMessage("--skill", ["add", ...words]);

const START = "nik has no `--skill`. Name the skill after the repository:";
const FORM = `${START}\n  nik add owner/repo <skill>`;

test("--skill names the command to type, with every skill and flag", () => {
  expect(hint("mattpocock/skills", "--skill", "tdd")).toBe(
    `${START}\n  nik add mattpocock/skills tdd`,
  );
  expect(hint("-y", "--skill=001", "o/r", "-s", "b.c", "-g")).toBe(
    "nik has no `--skill`. Name the skills after the repository:\n  nik add o/r 001 b.c -y -g",
  );
  expect(skillOptionMessage("-s", ["-p", "add", "-s", "add", "o/r"])).toBe(
    "nik has no `-s`. Name the skill after the repository:\n  nik add o/r add -p",
  );
});

test("--skill '*' names --all", () => {
  expect(hint("o/r", "--skill", "*", "-p")).toBe(
    "nik has no `--skill`. Use `--all` for every skill:\n  nik add o/r --all -p",
  );
});

test("a flag that has another name in nik gets a line, and its command line no command", () => {
  expect(hint("o/r", "--skill", "tdd", "-a", "claude-code", "-l")).toBe(
    `${FORM}\nFor one agent, use --agent, such as --agent claude.\nTo list the skills of a repository, use --list.`,
  );
});

const retyped = (...words: string[]): string =>
  retypeMessage(retypeFor(words.find((word) => !word.startsWith("-"))!)!, ["add", ...words]);

test("a bare name and a skills.sh page name the command to type", () => {
  const bare = "tdd looks like a skill name. Name its repository too:\n  nik add owner/repo";
  expect(retyped("tdd")).toBe(`${bare} tdd`);
  expect(retyped("-g", "tdd")).toBe(`${bare} tdd -g`);
  expect(retyped("tdd", "pdf")).toBe(`${bare} <skill>`);
  expect(retyped("tdd", "--list")).toBe(`${bare} <skill>`);

  const page = "https://skills.sh/mattpocock/skills";
  expect(retyped(page)).toEndWith("Name the repository:\n  nik add mattpocock/skills");
  expect(retyped(`${page}/tdd`, "-y")).toEndWith("the skill:\n  nik add mattpocock/skills tdd -y");
  expect(retyped(`${page}/-tdd`)).toEndWith("the skill:\n  nik add owner/repo <skill>");
  expect(retyped(`${page}/tdd`, "--copy")).toEndWith("the skill:\n  nik add owner/repo <skill>");
});

test("a missing ref of a GitHub address names owner/repo in the command", () => {
  const error = new RetypeError("It has a skill called tdd:", {
    repository: "https://github.com/o/r",
    skills: ["tdd"],
  });
  expect(retypeMessage(error, ["add", "https://github.com/o/r@tdd", "-p"])).toBe(
    "It has a skill called tdd:\n  nik add o/r tdd -p",
  );
});

test("a source that is another URL is never part of the command", () => {
  const error = new RetypeError("It has a skill called tdd:", {
    repository: "https://example.com/o/r?token=FAKE",
    skills: ["tdd"],
  });
  expect(retypeMessage(error, ["add", "https://example.com/o/r?token=FAKE@tdd"])).toBe(
    "It has a skill called tdd:\n  nik add owner/repo <skill>",
  );
});

const orders = <T>(items: T[]): T[][] =>
  items.length < 2
    ? [items]
    : items.flatMap((item, at) =>
        orders(items.filter((_, other) => other !== at)).map((rest) => [item].concat(rest)),
      );

const FORMS = [
  (name: string) => ["--skill", name],
  (name: string) => [`--skill=${name}`],
  (name: string) => ["-s", name],
];
// What the printed command says for each source.
const SOURCES = [
  ["o/r", "o/r"],
  ["octo_corp/a.b-c", "octo_corp/a.b-c"],
  ["https://github.com/mattpocock/skills", "mattpocock/skills"],
  ["https://github.com/o/r.git", "o/r"],
  ["https://github.com/o/a.b/", "o/a.b"],
] as const;
const NAMES = ["tdd", "001", "1e3", "true", "add", "codex", "My_Skill", "a.b", ".hidden"];
const FLAGS = [[], [["-g"]], [["-p"], ["-y"]], [["--yes"]]];

interface Line {
  parts: string[][];
  source: string;
  names: string[];
  flags: string[];
}

// Command lines of the printed shapes, each with what it asks for.
const shapes = (): Line[] =>
  SOURCES.flatMap(([typed, source]) =>
    [["*"], ...NAMES.flatMap((name) => [[name], [name, "pdf"]])].flatMap((names) =>
      FORMS.flatMap((form) =>
        FLAGS.flatMap((flags) =>
          orders([[typed], ...names.map(form), ...flags]).map((parts): Line => ({
            parts,
            source,
            names,
            flags: flags.flat(),
          })),
        ),
      ),
    ),
  );

const addCli = (): CAC => {
  const cli = cac("nik");
  cli
    .command("add <coordinate> [...skills]", "Add skills")
    .option("-g, --global", "Use global scope")
    .option("-p, --project", "Use project scope")
    .option("-a, --all", "Select all skills")
    .option("-y, --yes", "Skip confirmations");
  return cli;
};

const readByNik = (words: string[]) => {
  const cli = addCli();
  parseWords(cli, words);
  cli.matchedCommand!.checkUnknownOptions();
  const [source, ...names] = cli.args;
  const { all, global, project, yes } = cli.options;
  return { source, names: all ? ["*", ...names] : names, global, project, yes };
};

const pasted = (lines: string[]): string[][] => {
  const script = `nik() { printf '%s\\0' "$@"; printf '\\n\\0'; }\n${lines.join("\n")}\n`;
  const { stdout, exitCode } = Bun.spawnSync(["sh"], { stdin: Buffer.from(script) });
  expect(exitCode).toBe(0);
  const printed = stdout.toString().split("\n\0").slice(0, -1);
  return printed.map((words) => words.split("\0").slice(0, -1));
};

test("every printed command does exactly what was typed", () => {
  const lines = shapes();
  const commands = lines.map(({ parts }) => hint(...parts.flat()).split("\n  ")[1]!);
  const read = pasted(commands);

  expect(read).toHaveLength(lines.length);
  lines.forEach(({ source, names, flags }, at) => {
    const on = (...forms: string[]): true | undefined =>
      forms.some((flag) => flags.includes(flag)) || undefined;
    const does = readByNik(read[at]!);
    expect({ ...does, names: does.names.toSorted() }).toEqual({
      source,
      names: names.toSorted(),
      global: on("-g"),
      project: on("-p"),
      yes: on("-y", "--yes"),
    });
  });
});

test("a line with anything else on it gets no command", () => {
  const extras = [
    ["pdf"],
    ["a/b"],
    ["--"],
    ["-a", "claude-code"],
    ["-a"],
    ["--agent", "claude"],
    ["--agent=opencode", "codex"],
    ["--all"],
    ["--list"],
    ["-l"],
    ["-gy"],
    ["--global"],
    ["--copy"],
    ["--copy", "--path=001"],
    ["--min-release-age", "0"],
    ["--full-depth"],
    ["-s=x"],
    ["-sx"],
    ["--skill="],
    ["--skill"],
    ["--skill", "*"],
    ["--skill", "core-*"],
    ["--skill", "Two Words"],
    ["--skill", "skills/tdd"],
    ["--skill=-x"],
    ["--skill", ".."],
    ["--skill", "a\nb"],
  ];
  const lines = shapes().filter(({ names, flags }) => names[0] !== "*" && flags.length < 2);
  for (const { parts } of lines) {
    for (const extra of extras) {
      for (const at of parts.keys()) {
        const words = parts.toSpliced(at, 0, extra).flat();
        expect(hint(...words)).toContain("\n  nik add owner/repo <skill>");
      }
      // A trailing --skill has no name.
      expect(hint(...parts.flat(), ...extra)).toContain("\n  nik add owner/repo <skill>");
    }
  }
  expect(hint("o/r", "--skill", "tdd", "-g", "-p")).toBe(FORM);
  expect(hint("--skill", "tdd")).toBe(FORM);
});

test("a source that is not owner/repo gets no command, and is not repeated", () => {
  for (const source of [
    "http://github.com/o/r",
    "https://user:FAKE@github.com/o/r",
    "https://FAKE@github.com/o/r",
    "https://github.com:443/o/r",
    "https://github.com/o/r?token=FAKE",
    "https://github.com/o/r?",
    "https://github.com/o/r#readme",
    "https://github.com/o/r#",
    "https://github.com/o/r//",
    "https://github.com/o/r.git/",
    "https://github.com//o/r",
    "https://github.com/o",
    "https://github.com/o/",
    "https://github.com/o/..",
    "https://github.com/o/r/tree/main",
    "https://github.com/o/r@v1",
    "https://github.com/o/r%20x",
    "https://www.github.com/o/r",
    "https://gist.github.com/o/r",
    "https://github.com.evil.dev/o/r",
    "https://github.com@evil.dev/o/r",
    "https://github.dev/o/r",
    "https://gitlab.com/o/r",
    "github.com/o/r",
    "git+https://github.com/o/r",
    "ssh://git@github.com/o/r",
    "https://github.com/o/r\nx",
    "https://git.example.com/o/r?token=FAKE",
    "ssh://git:FAKE@host:org/repo",
    "git@github.com:o/r",
    "example.com/o",
    "o/r@v1",
    "o/r/pdf",
    "o/..",
    "./repo",
    "../repo",
    "-o/r",
    "tdd",
    "https://skills.sh/o/r",
  ]) {
    for (const skill of ["tdd", "*"]) expect(hint(source, "--skill", skill)).toBe(FORM);
  }
});
