import { splitFrontmatter } from "./frontmatter.ts";
import { markdownParser } from "./markdown-parser.ts";

export const lineStarts = (text: string): number[] => {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
};

// Zero-based line that holds `index`.
export const lineOf = (starts: readonly number[], index: number): number => {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (starts[mid]! <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo;
};

// Rules call this once per match on the same text, so the line index is kept for the last text.
let indexed: { text: string; starts: number[] } | undefined;

export const lineAt = (text: string, index: number): number => {
  if (indexed?.text !== text) indexed = { text, starts: lineStarts(text) };
  // Two scans of one file give equal copies of its text. Holding the current copy keeps the check
  // above from comparing every character for each match.
  indexed.text = text;
  return lineOf(indexed.starts, index) + 1;
};

// The line numbered `line` from one, or nothing past the end.
export const lineText = (text: string, line: number): string => {
  lineAt(text, 0);
  const { starts } = indexed!;
  return text.slice(starts[line - 1] ?? text.length, starts[line]);
};

// The whole lines that hold the text from `start` to `end`, and where the first one starts.
export const linesAround = (
  text: string,
  start: number,
  end: number,
): { text: string; start: number } => {
  const first = lineAt(text, start) - 1;
  const last = lineAt(text, Math.max(start, end - 1)) - 1;
  const { starts } = indexed!;
  const from = starts[first]!;
  return { text: text.slice(from, starts[last + 1] ?? text.length), start: from };
};

// The line around `index`, cut at `reach` characters each side so a long line costs each match the same.
export const lineWindow = (text: string, index: number, reach = 160): string => {
  const before = text.slice(Math.max(0, index - reach), index);
  const after = text.slice(index, index + reach);
  const end = after.indexOf("\n");
  return before.slice(before.lastIndexOf("\n") + 1) + (end === -1 ? after : after.slice(0, end));
};

const markdown = markdownParser();

type Token = ReturnType<typeof markdown.parse>[number];

export interface Fence {
  infoString: string;
  content: string;
  startLine: number;
  endLineExclusive: number;
}

const fenceOf = ({ type, map, info, content }: Token): Fence[] =>
  type === "fence" && map
    ? [{ infoString: info, content, startLine: map[0], endLineExclusive: map[1] }]
    : [];

export interface TextLink {
  label: string;
  href: string;
  line: number;
}

const BREAKS = new Set(["softbreak", "hardbreak"]);
const LABEL_PARTS = new Set(["text", "code_inline"]);

const linksOf = ({ type, map, children }: Token): TextLink[] => {
  if (type !== "inline" || !map || !children) return [];
  const links: TextLink[] = [];
  let line = map[0] + 1;
  let open: TextLink | undefined;
  for (const child of children) {
    if (BREAKS.has(child.type)) line++;
    if (child.type === "link_open" && child.markup !== "autolink") {
      open = { label: "", href: String(child.attrGet("href") ?? ""), line };
    } else if (child.type === "link_close" && open) {
      links.push(open);
      open = undefined;
    } else if (open && LABEL_PARTS.has(child.type)) {
      open.label += child.content;
    }
  }
  return links;
};

export interface Blocks {
  fences: Fence[];
  links: TextLink[];
}

const blocksOf = (text: string): Blocks => {
  const tokens = markdown.parse(text, {});
  return { fences: tokens.flatMap(fenceOf), links: tokens.flatMap(linksOf) };
};

// Fences and links as if raw HTML were text, so a fence inside an HTML block still counts. A line
// in the frontmatter can change how the body reads, so the body is also read alone.
export const blockReadings = (text: string): Blocks[] => {
  const { frontmatter, body } = splitFrontmatter(text);
  return frontmatter ? [blocksOf(text), blocksOf(body)] : [blocksOf(text)];
};

const fencedLines = ({ fences }: Blocks): Set<number> => {
  const lines = new Set<number>();
  for (const fence of fences) {
    for (let line = fence.startLine; line < fence.endLineExclusive; line += 1) lines.add(line);
  }
  return lines;
};

// Where the two readings of a body line disagree, the line stays.
export const stripFencedCode = (text: string): string => {
  const [whole, body = whole!] = blockReadings(text).map(fencedLines);
  const bodyLine = lineStarts(splitFrontmatter(text).frontmatter).length - 1;
  return text
    .split("\n")
    .map((line, i) => (whole!.has(i) && (i < bodyLine || body.has(i)) ? "" : line))
    .join("\n");
};
