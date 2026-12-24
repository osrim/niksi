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
import { fencesAndLinks, type Fence, type TextLink } from "../skill/text.ts";
import { fileName, pathParts } from "./archive.ts";
import { bundledPaths, bundledReference } from "./bundled-reference.ts";
import type { LocalLink } from "./confusable-host.ts";
import { proseJudge, type ProseJudge } from "./context.ts";
import { isMedia } from "./file-signature.ts";
import { proseSentences, type Sentence } from "./prose.ts";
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
  // Plain prose is split as Markdown, but only Markdown prose is judged: `afterProhibition` and
  // `demoted` are always false elsewhere.
  readonly statements: Statement[];
  // Empty for code.
  readonly sentences: Sentence[];
  readonly fences: Fence[];
  readonly links: TextLink[];
  // Text a reader of the rendered Markdown does not see. Empty for any other kind.
  readonly hidden: Hidden[];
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
  map: () => MarkdownMap;
  markdownStatements: () => Statement[];
  codeStatements: () => Statement[];
  fencesAndLinks: () => ReturnType<typeof fencesAndLinks>;
}

type Readings = (text: string) => Reading;

const createReadings = (): Readings => {
  const byText = new Map<string, Reading>();
  return (text) => {
    const known = byText.get(text);
    if (known) return known;
    const map = once(() => mapMarkdown(text));
    const reading = {
      map,
      markdownStatements: once(() => shellStatements(text, map())),
      codeStatements: once(() => shellStatements(text)),
      fencesAndLinks: once(() => fencesAndLinks(text)),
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
  const sentences = once(() => (kind === "code" ? [] : proseSentences(text, map())));
  const isBundled = once(() => bundledReference(file, text, bundled()));
  return {
    ...decoded,
    path: file.path,
    name: fileName(file),
    kind,
    isEntry: file.path === "SKILL.md",
    isScript: SCRIPT_EXTS.has(extension) || startsWithShebang(file),
    get statements() {
      return kind === "code" ? reading.codeStatements() : reading.markdownStatements();
    },
    get sentences() {
      return sentences();
    },
    get fences() {
      return reading.fencesAndLinks().fences;
    },
    get links() {
      return reading.fencesAndLinks().links;
    },
    get hidden() {
      return map()?.hidden ?? [];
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
