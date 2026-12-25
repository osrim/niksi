import { extname } from "node:path";
import {
  decodeText,
  isSymlink,
  MODE_FILE,
  startsWithShebang,
  type DecodedText,
  type SkillFile,
} from "../skill/files.ts";
import { mapMarkdown, type Context, type Hidden, type MarkdownMap } from "../skill/markdown.ts";
import { blockReadings, type Blocks, type Fence, type TextLink } from "../skill/text.ts";
import { fileName, pathParts } from "./archive.ts";
import { bundledPaths, bundledReference } from "./bundled-reference.ts";
import type { LocalLink } from "./confusable-host.ts";
import { proseJudge, type ProseJudge } from "./context.ts";
import { maskExfilPaths } from "./exfil-host.ts";
import { isMedia } from "./file-signature.ts";
import { MASK, maskText } from "./redact.ts";
import { proseSentences, sentences, type Sentence } from "./prose.ts";
import { shellStatements, type Statement } from "./shell.ts";

// Everything a rule can ask about one text file. Each answer is worked out when a rule first asks
// and kept for the scan, so a rule never decodes, maps, or splits a text itself.
export interface TextFile extends DecodedText, ProseJudge {
  path: string;
  // The base name, inside its archive for an archive member.
  name: string;
  // `.md` is Markdown and `.txt` plain prose. Any other text file is code.
  kind: "markdown" | "plain" | "code";
  // The SKILL.md that an agent loads.
  isEntry: boolean;
  isScript: boolean;
  // The text with its secrets masked, also one that spans lines, and the paths of webhooks. Every line keeps its number, not its
  // columns.
  readonly maskedText: string;
  // Plain prose is split as Markdown, but only Markdown prose is judged: `afterProhibition` and
  // `demoted` are always false elsewhere.
  readonly statements: Statement[];
  // Empty for code.
  readonly sentences: Sentence[];
  // The fences of the whole text, then, after a frontmatter, those of the body read alone. A
  // finding in either reading counts.
  readonly fenceReadings: Fence[][];
  // The links that either reading finds, each place once.
  readonly links: TextLink[];
  // Text a reader of the rendered Markdown does not see. Empty for any other kind.
  readonly hidden: Hidden[];
  readonly hiddenSentences: Sentence[];
  isHidden: (index: number) => boolean;
  // A Markdown code span or block, and any place in code.
  isCode: (index: number) => boolean;
  // The link names a file of the skill, not a host.
  isBundled: (link: LocalLink) => boolean;
  // The statements of shell text quoted in this file, such as the body of a substitution.
  statementsIn: (body: string) => Statement[];
}

// What a rule reads besides text files. Bytes of a media file that decode as text are read by
// default, and the target path of a symlink is not.
export interface Reach {
  symlinkTargets?: boolean;
  media?: boolean;
}

export interface Texts {
  texts: (reach?: Reach) => TextFile[];
  // Text found inside a file, read as a plain text file of its own: nothing in it is demoted.
  plainText: (body: string) => Texts;
}

export interface SkillText extends Texts {
  files: SkillFile[];
  // Undefined for a binary file. The text of a symlink is its target.
  textOf: (file: SkillFile) => TextFile | undefined;
}

const once = <T>(work: () => T): (() => T) => {
  let done: { value: T } | undefined;
  return () => (done ??= { value: work() }).value;
};

// What a text reads as in each mode, whatever file holds it.
interface Reading {
  masked: () => string;
  map: () => MarkdownMap;
  markdownStatements: () => Statement[];
  codeStatements: () => Statement[];
  markdownSentences: () => Sentence[];
  plainSentences: () => Sentence[];
  blocks: () => Blocks[];
  links: () => TextLink[];
}

type Readings = (text: string) => Reading;

const placeOf = ({ line, label }: TextLink): string => `${line}\0${label}`;

// Many links can share one long target. As a key of its own on an object, it is read in full once
// for each string that holds it. Joined to the place, or as a `Map` key, it is read for every link.
const linksOf = ([whole, body]: Blocks[]): TextLink[] => {
  if (!body) return whole!.links;
  const known: Record<string, Map<string, number>> = Object.create(null);
  for (const link of whole!.links) {
    const places = (known[link.href] ??= new Map<string, number>());
    places.set(placeOf(link), (places.get(placeOf(link)) ?? 0) + 1);
  }
  const added = body.links.filter((link) => {
    const places = known[link.href];
    const count = places?.get(placeOf(link)) ?? 0;
    if (count > 0) places!.set(placeOf(link), count - 1);
    return count === 0;
  });
  return [...whole!.links, ...added].toSorted((a, b) => a.line - b.line);
};

const createReadings = (): Readings => {
  const byText = new Map<string, Reading>();
  return (text) => {
    const known = byText.get(text);
    if (known) return known;
    const map = once(() => mapMarkdown(text));
    const blocks = once(() => blockReadings(text));
    const reading = {
      // An equal text is the same string, so what is kept for one serves the other.
      masked: once(() => {
        const masked = maskExfilPaths(maskText(text), MASK);
        return masked === text ? text : masked;
      }),
      map,
      markdownStatements: once(() => shellStatements(text, map())),
      codeStatements: once(() => shellStatements(text)),
      markdownSentences: once(() => proseSentences(text, map())),
      plainSentences: once(() => sentences(text)),
      blocks,
      links: once(() => linksOf(blocks())),
    };
    byText.set(text, reading);
    return reading;
  };
};

const CODE_CONTEXTS = new Set<Context>(["inline", "fence", "indented"]);
const SCRIPT_EXTS = new Set([".sh", ".bash", ".zsh", ".py", ".js", ".mjs", ".cjs", ".ts"]);

const kindOf = (extension: string): TextFile["kind"] => {
  if (extension === ".md") return "markdown";
  return extension === ".txt" ? "plain" : "code";
};

const textFile = (
  file: SkillFile,
  decoded: DecodedText,
  readings: Readings,
  bundled: () => Set<string>,
): TextFile => {
  const { text } = decoded;
  const extension = extname(file.path).toLowerCase();
  const kind = kindOf(extension);
  const reading = readings(text);
  const map = (): MarkdownMap | undefined => (kind === "markdown" ? reading.map() : undefined);
  const judge = once(() => proseJudge(pathParts(file), text, map()));
  const hidden = (): Hidden[] => map()?.hidden ?? [];
  const hiddenSentences = once(() =>
    hidden().flatMap(({ start, end }) => {
      const span = text.slice(start, end);
      const offset = start + span.length - span.trimStart().length;
      const found = readings(span.trim()).plainSentences();
      return found.map(({ index, text: sentence }) => ({ index: index + offset, text: sentence }));
    }),
  );
  const isBundled = once(() => bundledReference(file, text, bundled()));
  return {
    ...decoded,
    path: file.path,
    name: fileName(file),
    kind,
    isEntry: file.path === "SKILL.md",
    isScript: SCRIPT_EXTS.has(extension) || startsWithShebang(file),
    get maskedText() {
      return reading.masked();
    },
    get statements() {
      return kind === "code" ? reading.codeStatements() : reading.markdownStatements();
    },
    get sentences() {
      if (kind === "code") return [];
      return kind === "markdown" ? reading.markdownSentences() : reading.plainSentences();
    },
    get fenceReadings() {
      return reading.blocks().map(({ fences }) => fences);
    },
    get links() {
      return reading.links();
    },
    get hidden() {
      return hidden();
    },
    get hiddenSentences() {
      return hiddenSentences();
    },
    isHidden: (index) => map()?.contextAt(index) === "hidden",
    isCode: (index) =>
      kind === "markdown" ? CODE_CONTEXTS.has(map()!.contextAt(index)) : kind === "code",
    isBundled: (link) => isBundled()(link),
    afterProhibition: (index) => judge().afterProhibition(index),
    demoted: (index) => judge().demoted(index),
    statementsIn: (body) => readings(body).codeStatements(),
  };
};

// A text that no skill file holds, such as hidden text or a rule test.
const looseText = (path: string, text: string, readings: Readings): TextFile => {
  const file = { path, content: Buffer.from(text), mode: MODE_FILE };
  return textFile(file, { text, nuls: 0 }, readings, () => bundledPaths([file]));
};

export const readText = (path: string, text: string): TextFile =>
  looseText(path, text, createReadings());

const plainTexts =
  (readings: Readings) =>
  (body: string): Texts => {
    const file = looseText("hidden.txt", body, readings);
    return { texts: () => [file], plainText: plainTexts(readings) };
  };

// The one place that decides which files a scan reads as text. Every answer lives as long as the
// returned value, which is one scan.
export const readSkill = (files: SkillFile[]): SkillText => {
  const readings = createReadings();
  const bundled = once(() => bundledPaths(files));
  const read = new Map(
    files.map((file) => [
      file,
      once(() => {
        const decoded = decodeText(file);
        return decoded && textFile(file, decoded, readings, bundled);
      }),
    ]),
  );
  const textOf = (file: SkillFile): TextFile | undefined => read.get(file)?.();
  return {
    files,
    textOf,
    texts: ({ symlinkTargets = false, media = true } = {}) =>
      files.flatMap((file) => {
        if (isSymlink(file.mode) && !symlinkTargets) return [];
        if (!media && isMedia(file)) return [];
        return textOf(file) ?? [];
      }),
    plainText: plainTexts(readings),
  };
};
