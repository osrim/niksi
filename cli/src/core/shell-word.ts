// One word of a command to paste into a POSIX shell: plain when safe, else single-quoted.
export const shellWord = (word: string): string =>
  /^[\w./:@%+=-]+$/u.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
