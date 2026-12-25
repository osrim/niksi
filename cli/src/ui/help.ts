import { wrapAnsi } from "fast-wrap-ansi";
import { bold, dim, joinText, type SafeText } from "./style.ts";

export interface HelpSection {
  title?: string;
  body: string;
}

export interface CommandHelp {
  description: string;
  coordinate?: string;
  examples: string[];
}

const HOME: HelpSection[] = [
  { body: "Install, review, and update agent skills." },
  {
    title: "Start",
    body: [
      "  nik add owner/repo        Pick skills from a repository",
      "  nik adopt                 Bring in skills you already have",
      "  nik install               Get the skills in this project's niksi-lock.json",
    ].join("\n"),
  },
  {
    title: "Keep up",
    body: [
      "  nik list                  See what you have",
      "  nik update                Review and take updates",
      "  nik audit                 Scan what you have again",
    ].join("\n"),
  },
  { title: "Change", body: "  nik remove, disable, enable, prune" },
];

const HOME_FOOTER = [
  "nik <command> --help      Options and examples",
  "nik completion <shell>    Complete commands with Tab",
  "github.com/osrim/niksi    Docs",
].join("\n");

const MIN_TEXT_WIDTH = 24;
const LABEL = /^ *\S.*? {2,}(?=\S)/u;

// Piped output keeps whole lines, so a log reader can still match them.
export const helpWidth = (): number | undefined =>
  process.stdout.isTTY && process.stdout.columns ? process.stdout.columns : undefined;

const indent = (text: string): string => text.replaceAll(/^/gmu, "  ");

const indentOf = (line: string): string => /^ */u.exec(line)![0];

const wrapWithin = (text: string, width: number, hanging: string): string =>
  wrapAnsi(text, Math.max(width - hanging.length, 1)).replaceAll("\n", `\n${hanging}`);

// Rows of "label  text" keep their column. When the column gets too narrow, the text goes below.
export const wrapHelp = (body: string, width: number | undefined): string => {
  const lines = body.split("\n").map((line) => line.trimEnd());
  if (width === undefined || lines.every((line) => Bun.stringWidth(line) <= width)) {
    return lines.join("\n");
  }
  const stacked = lines.some((line) => {
    const label = LABEL.exec(line)?.[0];
    return label !== undefined && width - label.length < MIN_TEXT_WIDTH;
  });
  return lines
    .map((line) => {
      const lead = indentOf(line);
      const label = LABEL.exec(line)?.[0] ?? lead;
      const text = line.slice(label.length);
      if (label === lead || !stacked) {
        return label + wrapWithin(text, width, " ".repeat(label.length));
      }
      const below = `${lead}  `;
      return `${label.trimEnd()}\n${below}${wrapWithin(text, width, below)}`;
    })
    .join("\n");
};

// The backslash keeps a wrapped example one command when it is pasted.
const wrapExample = (example: string, width: number | undefined): string => {
  if (width === undefined || Bun.stringWidth(example) + 2 <= width) return `  ${example}`;
  const words = example.split(" ");
  const widest = Math.max(
    ...words.map((word, at) => Bun.stringWidth(word) + (at < words.length - 1 ? 2 : 0)),
  );
  const hanging = " ".repeat(Math.min(4, Math.max(0, width - widest)));
  return `  ${wrapWithin(example, width - 2, hanging).replaceAll("\n", " \\\n")}`;
};

export const applyCommandHelp = (
  sections: HelpSection[],
  help: CommandHelp,
  width: number | undefined,
): void => {
  sections.splice(2, 0, { title: "Description", body: indent(help.description) });
  if (help.coordinate) {
    sections.splice(3, 0, { title: "Coordinate", body: indent(help.coordinate) });
  }
  for (const section of sections) section.body = wrapHelp(section.body, width);
  sections.push({
    title: "Examples",
    body: help.examples.map((example) => wrapExample(example, width)).join("\n"),
  });
};

export const homePage = (width: number | undefined): SafeText => {
  const blocks = HOME.map(({ title, body }) =>
    joinText([...(title ? [bold(title)] : []), ...wrapHelp(body, width).split("\n")], "\n"),
  );
  const footer = joinText(wrapHelp(HOME_FOOTER, width).split("\n").map(dim), "\n");
  return joinText([...blocks, footer], "\n\n");
};
