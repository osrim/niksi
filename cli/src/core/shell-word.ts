// One word of a command to paste into a POSIX shell: plain when safe, else single-quoted. zsh reads
// a leading = as the path of a command.
export const shellWord = (word: string): string =>
  /^(?!=)[\w./:@%+=-]+$/u.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

// A skill to paste after a coordinate. Behind `./`, a leading dash does not read as a flag, and the
// word selects the same skill, because a listing reads it as a path first and then as a name.
export const skillWord = (selector: string): string =>
  shellWord(selector.startsWith("-") ? `./${selector}` : selector);

// A `nik` command to paste. Skill names follow the flags behind `--` when one starts with a dash,
// so the command reads them as names, not options.
export const nikCommand = (
  command: string,
  names: readonly string[],
  flags: readonly string[] = [],
): string => {
  const words = names.map(shellWord);
  const shown = flags.filter(Boolean);
  const parts = names.some((name) => name.startsWith("-"))
    ? [...shown, "--", ...words]
    : [...words, ...shown];
  return ["nik", command, ...parts].join(" ");
};
