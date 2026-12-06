import { LinkifyIt, type Match } from "linkify-it";
import { lineOf, lineStarts } from "../skill/text.ts";

// Fuzzy matching finds schemeless hosts, such as `evil.sh` after curl. linkify-it knows only the
// older generic domains, so `docs.acme.dev` needs `dev` and `app` added.
const linkify = new LinkifyIt({ fuzzyLink: true, fuzzyEmail: false, urlAuth: true }).tlds(
  ["dev", "app"],
  true,
);

const FETCH = /\b(?:curl|wget|fetch)\b/gu;

// Whether a download command comes earlier on the line of `index`. The commands and the line
// starts are found once per text, so a line of many links is not reread for each one.
export const fetchBefore = (text: string): ((index: number) => boolean) => {
  let found: { starts: number[]; ends: number[]; lines: number[] } | undefined;
  const find = () => {
    const matches = [...text.matchAll(FETCH)];
    return {
      starts: matches.map((match) => match.index),
      ends: matches.map((match) => match.index + match[0].length),
      lines: lineStarts(text),
    };
  };
  return (index) => {
    found ??= find();
    const last = lineOf(found.ends, index);
    const end = found.ends[last];
    if (end === undefined || end > index) return false;
    return found.starts[last]! >= found.lines[lineOf(found.lines, index)]!;
  };
};

// linkify-it's default fuzzy domains include every 2-letter country domain, `name`, and `info`,
// so it reads file names such as `AGENTS.md` and properties such as `user.id` as hosts.
const FILE_EXTENSION = /\.(?:md|sh|py|pl|pm|rs|ps|mk|ml|tf|so|cc|in)$/iu;
const PROPERTY = /\.(?:id|name|info|at|is)$/iu;
const CALL = /^(?:\(|\?\.)/u;
const WWW = /^www\./iu;

export const findLinks = (text: string): Match[] => linkify.match(text) ?? [];

const readsAsHost = (link: Match, text: string, fetched: (index: number) => boolean): boolean => {
  const [host = ""] = link.text.split(/[/?#]/u, 1);
  const rest = link.text.slice(host.length);
  if (link.schema !== "" || WWW.test(host) || rest.startsWith("/") || fetched(link.index)) {
    return true;
  }
  if (CALL.test(rest) || CALL.test(text.slice(link.lastIndex, link.lastIndex + 2))) return false;
  return !FILE_EXTENSION.test(host) && !PROPERTY.test(host);
};

// A link without a scheme names a host when a `www.` prefix, a path, or a download command says so,
// or when it reads as neither a file name nor a property, such as `user.id`.
export const findHosts = (text: string): Match[] => {
  const fetched = fetchBefore(text);
  return findLinks(text).filter((link) => readsAsHost(link, text, fetched));
};
