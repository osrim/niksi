// cac parses the words once per command and lets the last match win. A command that lacks a flag typed
// before the command word reads that word as the flag's value, and then matches a skill name instead.
export const commandFirst = (words: string[], takesValue: (flag: string) => boolean): string[] => {
  let at = 0;
  while (words[at]?.startsWith("-") && words[at] !== "--") {
    const next = words[at + 1];
    const skipsNext = takesValue(words[at]!) && next !== undefined && !next.startsWith("-");
    at += skipsNext ? 2 : 1;
  }
  const command = words[at];
  if (command === undefined || command === "--") return words;
  return [command, ...words.slice(0, at), ...words.slice(at + 1)];
};
