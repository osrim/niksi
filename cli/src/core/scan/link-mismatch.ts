import type { TextLink } from "../skill/text.ts";
import type { Detected, Severity } from "./index.ts";
import { findLinks } from "./linkify.ts";
import { matchDetail } from "./redact.ts";
import { strongest } from "./severity.ts";
import type { TextFile } from "./skill-text.ts";

// Without a scheme or a path, these name a file that shares its extension with a country domain.
const FILE_NAME = /^[^/]+\.(?:md|sh|py|pl|pm|rs|ps|mk|ml|tf|so|cc|in)$/iu;

const RUNS_SCRIPT = /\.(?:sh|py|ps1)$/iu;

const parse = (url: string): URL | undefined => {
  try {
    return new URL(url.startsWith("//") ? `https:${url}` : url);
  } catch {
    return undefined;
  }
};

const hostOf = (url: URL | undefined): string | undefined =>
  url?.hostname.toLowerCase().replace(/^www\./u, "") || undefined;

// The label is a host only when the whole of it is one URL or bare host.
const labelHost = (label: string): string | undefined => {
  const text = label.trim();
  const found = findLinks(text);
  const [match] = found;
  if (found.length !== 1 || match!.index !== 0 || match!.lastIndex !== text.length)
    return undefined;
  if (match!.schema === "" && FILE_NAME.test(text)) return undefined;
  return hostOf(parse(match!.url));
};

const related = (a: string, b: string): boolean =>
  a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

// Past what a finding shows of a target, with room to mask a secret in it.
const SHOWN_TARGET = 2048;

const linkText = ({ label, href }: TextLink): string =>
  `${label.trim()} → ${href.slice(0, SHOWN_TARGET)}`;

interface Target {
  host: string | undefined;
  dangerous: boolean;
}

interface Mismatch extends TextLink {
  severity: Severity;
}

export const linkMismatch = (
  { links }: TextFile,
  // Gets the target's host and path, such as `hooks.slack.com/services/T0`.
  isExfil: (hostAndPath: string) => boolean,
): Detected | undefined => {
  // Many links can share one long target, so each target is judged once.
  const targets: Record<string, Target> = Object.create(null);
  const targetOf = (href: string): Target => {
    const url = parse(href);
    const dangerous =
      url !== undefined && (RUNS_SCRIPT.test(url.pathname) || isExfil(url.host + url.pathname));
    return { host: hostOf(url), dangerous };
  };
  const found = links.flatMap((link): Mismatch[] => {
    const shown = labelHost(link.label);
    if (!shown) return [];
    const { host, dangerous } = (targets[link.href] ??= targetOf(link.href));
    if (!host || related(shown, host)) return [];
    return [{ ...link, severity: dangerous ? "critical" : "warn" }];
  });
  const best = strongest(found);
  if (!best) return undefined;
  return {
    severity: best.severity,
    line: best.line,
    detail: matchDetail(linkText(best), found.length),
    matches: found.map((link) => ({
      severity: link.severity,
      line: link.line,
      text: link.href,
      evidence: link.label.trim(),
      quote: { text: linkText(link), at: 0 },
    })),
  };
};
