const MAX_LENGTH = 255;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const trimDotsAndHyphens = (name: string): string =>
  name.replace(/^[.-]+/u, "").replace(/(?<![.-])[.-]+$/u, "");

const nonAsciiFolder = (name: string): string => {
  const cleaned = name
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/(?<start>^|-)[\p{M}-]+/gu, "$<start>");
  let folder = "";
  let bytes = 0;
  for (const { segment } of graphemes.segment(cleaned)) {
    bytes += Buffer.byteLength(segment);
    if (bytes > MAX_LENGTH) break;
    folder += segment;
  }
  return folder.replace(/-$/u, "");
};

// The folder `npx skills` installs a skill in: `sanitizeName` in vercel-labs/skills src/skills/sanitize.ts.
export const npxFolder = (name: string): string => {
  const normalized = name.toLowerCase().normalize("NFC");
  const ascii = trimDotsAndHyphens(normalized.replace(/[^a-z0-9._]+/gu, "-")).slice(0, MAX_LENGTH);
  if (/[a-z0-9]/u.test(ascii)) return ascii;
  return nonAsciiFolder(normalized) || ascii || "unnamed-skill";
};
