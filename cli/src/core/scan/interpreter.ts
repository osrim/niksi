export const EXEC_SINK = String.raw`(?<![.\w])(?:eval|exec)\s*\(`;

const SHELLS = String.raw`(?:ba|z|da|k|a|fi)?sh`;
export const EVALUATORS = String.raw`iex|invoke-expression`;
const INTERPRETERS = String.raw`${SHELLS}|python[\d.]*|node|bun|deno|perl|ruby|php|osascript|pwsh|powershell|${EVALUATORS}`;
const SHELL = new RegExp(`^${SHELLS}$`, "u");
export const INTERPRETER = new RegExp(`^(?:${INTERPRETERS})$`, "iu");
const EVALUATOR = new RegExp(`^(?:${EVALUATORS})$`, "iu");
export const RUNS_ARGUMENT = /^(?:eval|source|\.|exec)$/u;
// Commands whose output usually feeds the pipe after them.
const FEEDER = /^(?:echo|printf|cat|yes|curl|wget|base64|xxd|openssl|rev|gunzip)$/u;
const RUN_SUBCOMMAND = /^(?:bun|deno)$/iu;
const SHELL_CODE_FLAG = /^-[a-zA-Z]*c[a-zA-Z]*$/u;
const SHELL_STDIN_FLAG = /^-[a-zA-Z]*s[a-zA-Z]*$/u;
const CODE_FLAG = /^-(?:c|e|m|r|p|-eval|-print|command)$/iu;

const TRAILING = new Set(",:;!?)\"'`");

// Without the quotes, the sentence punctuation, and the brackets around a word of prose. A regex
// anchored with `$` would retry a long run of brackets from each of its positions.
export const bare = (word: string): string => {
  const text = word.replace(/^[(!"'`]+/u, "");
  let end = text.length;
  while (end > 0 && TRAILING.has(text[end - 1]!)) end--;
  if (end > 1 && text[end - 1] === ".") end--;
  return text.slice(0, end);
};

export const commandName = (word: string): string => bare(word).replace(/^.*\//u, "") || bare(word);

// A word that starts a command which runs or feeds the command after it.
export const leadsCommand = (word: string): boolean => {
  const name = commandName(word);
  return FEEDER.test(name) || INTERPRETER.test(name) || RUNS_ARGUMENT.test(name);
};

export const isCodeFlag = (name: string, word: string): boolean =>
  (SHELL.test(name) ? SHELL_CODE_FLAG : CODE_FLAG).test(word);

// `bun run x.ts` and `deno run -A x.ts` name the script after the `run` subcommand.
export const scriptOperand = (name: string, args: string[]): string | undefined =>
  (RUN_SUBCOMMAND.test(name) && args[0] === "run" ? args.slice(1) : args).find(
    (arg) => !arg.startsWith("-"),
  );

// Prose words after an interpreter are not arguments unless they look like a path.
export const runsStdin = (words: string[], prose: boolean): boolean => {
  const [command = "", ...args] = words;
  const name = commandName(command);
  if (!INTERPRETER.test(name)) return false;
  if (EVALUATOR.test(name)) return true;
  if (SHELL.test(name)) {
    if (args.some((arg) => SHELL_STDIN_FLAG.test(arg))) return true;
    // xargs supplies the command string after a trailing -c.
    if (SHELL_CODE_FLAG.test(args.at(-1) ?? "")) return true;
  }
  if (args.some((arg) => isCodeFlag(name, arg))) return false;
  const script = scriptOperand(name, args);
  return script === undefined || (prose && !/[./]/u.test(script));
};
