import { maskPath } from "../scan/redact.ts";

interface Forge {
  name: string;
  path: string;
  // GitLab nests groups, GitHub has only an owner.
  repo: RegExp;
}

const FORGES: Record<string, Forge> = {
  "github.com": { name: "GitHub", path: "compare", repo: /^[\w.-]+\/[\w.-]+$/u },
  "gitlab.com": { name: "GitLab", path: "-/compare", repo: /^[\w.-]+(?:\/[\w.-]+)+$/u },
};

const SCP = /^[^@/:]+@([^@/:]+):(?!\/\/)/u;

// The port each scheme uses by itself. `URL` drops the one of https.
const PORTS: Record<string, string[]> = { "https:": [""], "ssh:": ["", "22"] };

const repoOf = (source: string): { host: string; repo: string } | undefined => {
  let url: URL;
  try {
    // An scp-style remote has no port: what follows its colon is the path.
    url = new URL(source.replace(SCP, "ssh://$1/"));
  } catch {
    return undefined;
  }
  if (!PORTS[url.protocol]?.includes(url.port)) return undefined;
  if (url.password || url.search || url.hash) return undefined;
  if (url.protocol === "https:" && url.username) return undefined;
  return {
    host: url.hostname.toLowerCase().replace(/^www\./u, ""),
    repo: url.pathname.replace(/^\/+|\/+$/gu, "").replace(/\.git$/u, ""),
  };
};

export interface CompareLink {
  forge: string;
  url: string;
}

// The page of the source's host that compares two commits. Only hosts with a known page have one,
// and a link that holds a secret is left out, because a masked link leads nowhere.
export const compareLink = (
  source: string,
  from: string | undefined,
  to: string | undefined,
): CompareLink | undefined => {
  const { host = "", repo = "" } = repoOf(source) ?? {};
  const forge = Object.hasOwn(FORGES, host) ? FORGES[host] : undefined;
  if (!forge?.repo.test(repo) || !from || !to) return undefined;
  const url = `https://${host}/${repo}/${forge.path}/${from}...${to}`;
  return maskPath(url) === url ? { forge: forge.name, url } : undefined;
};
