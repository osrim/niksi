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

const REMOTE =
  /^(?:https:\/\/(?:www\.)?|ssh:\/\/(?:[^@/]+@)?|[^@/:]+@(?=[^/:]+:))([^@/:]+)[/:](.+?)(?:\.git)?\/*$/iu;

export interface CompareLink {
  forge: string;
  url: string;
}

// The page of the source's host that compares two commits. Only hosts with a known page have one.
export const compareLink = (
  source: string,
  from: string | undefined,
  to: string | undefined,
): CompareLink | undefined => {
  const [, host = "", repo = ""] = REMOTE.exec(source) ?? [];
  const forge = Object.hasOwn(FORGES, host.toLowerCase()) ? FORGES[host.toLowerCase()] : undefined;
  if (!forge?.repo.test(repo) || !from || !to) return undefined;
  return {
    forge: forge.name,
    url: `https://${host.toLowerCase()}/${repo}/${forge.path}/${from}...${to}`,
  };
};
