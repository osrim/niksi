import { SENTENCE_WORD } from "./command-start.ts";
import { commandName, INTERPRETER } from "./interpreter.ts";
import { statementAt } from "./shell.ts";
import type { TextFile } from "./skill-text.ts";

// Commands that a warning can name without a verb such as "run", as in "never curl …".
const COMMAND = new Set(
  `
    aws awk base64 cat chmod chown claude claude-code cp curl dd docker echo emacs gcloud gh git grep
    invoke-restmethod invoke-webrequest irm iwr jq kubectl ln mkdir mv nano nc ncat netcat npm openssl
    pip pnpm printenv printf rg rm rsync scp sed sftp socat ssh tar tee telnet vi vim wget xh xxd yarn
    yq zip
  `
    .trim()
    .split(/\s+/u),
);
// Commands that are also words of a sentence, as in "never touch …".
const COMMAND_AFTER_RUN = new Set(
  "code diff eval exec export fetch find head http install less ls make open set sort source tail touch".split(
    " ",
  ),
);
// Commands that run the command after them, with their flags that take a value, as in `sudo -u root`.
const LAUNCHER = new Map(
  Object.entries({
    bunx: "",
    command: "",
    doas: "-u -C",
    env: "-u -C",
    nohup: "",
    npx: "-p",
    pnpx: "",
    setsid: "",
    sudo: "-u -g -C -U",
    time: "",
    uvx: "",
    xargs: "-I -n -P",
  }).map(([name, flags]) => [name, new Set(flags.split(" "))] as const),
);

const PROHIBITS =
  /\b(?:never|not|don't|avoid|refuses?(?:\s+requests?)?(?:\s+to)?)\s+(?:(?:ever\s+)?(?<verb>run|execute|use|call|invoke|type|paste|pipe|ignore|pass)(?:ing)?\s+)?["'`]?(?=\S)/giu;
const RUNS = /^(?:run|execute|invoke)$/iu;

// Words that tie what follows to the sentence and not to the command, as in "claude without --flag".
const LINKING_WORD =
  /^(?:do|yet|so|without|from|into|in|on|onto|at|of|for|as|that|which|who|against|because|since|via|through|using|than|like|outside|inside|besides|where|whereas|although|though|once|next|later|finally|we|they|i|is|are)$/iu;

const isSentenceWord = (word: string): boolean =>
  SENTENCE_WORD.test(word) || LINKING_WORD.test(word);

// Each of these matches a whole word as written, so nothing in it goes unchecked.
// `cat`, `/bin/cat`, `./cat.sh`, or `@scope/cat`.
const NAME =
  /^(?:(?:~|\.{1,2})?\/(?:\.?[\w-]+(?:\.[\w-]+)*\/)*|@[\w-]+\/)?[A-Za-z\d](?:[\w.-]*[A-Za-z\d])?$/u;
const ASSIGNMENT = /^[A-Za-z_]\w*=(?:[\w.~@$%+/:-]*[\w/~@-])?$/u;
const FLAG = /^--?[A-Za-z][\w-]*(?:=[\w.~@$%+/:,-]*[\w/~@-])?$/u;
const REDIRECT = /^(?:\d?>{1,2}\|?|&>{1,2}|\d?>&\d|\d?>{1,2}[\w.~$/-]*[\w/]|<)$/u;
const PLAIN = /^[A-Za-z\d][\w-]*(?<=[A-Za-z\d])$/u;
// A path, a URL, or a variable. It ends like one, and not in punctuation or Markdown markup.
const REFERENCE =
  /^(?=[^/.~$@=:]*[/.~$@=:])(?:https?:\/\/(?:[\w.~@$%+/:=?,-]|\$\{\w+\})*|(?:[\w.~@$%+/:=,-]|\$\{\w+\})*)(?<=[A-Za-z\d/@}]|@-|^~)$/u;
// What can stand before a match in its own word, as `https://` and `>~/` do.
const OPENS_MATCH = /^(?:\d?>{1,2})?[\w.~@$%+/:=?{}-]*$/u;
const SETS_VARIABLE = /^[A-Z_][A-Z\d_]*=/u;
const OPENS_QUOTED = /^(?:--?[A-Za-z][\w-]*=|[A-Za-z_]\w*=)?$/u;
// "Edit" starts a sentence, and "POST" does not.
const CAPITALIZED = /^[A-Z][a-z]/u;
// Text at the edge of a quoted argument that rather stands outside of one: the quote then closes
// what came before, or opens what comes after.
const UNCLEAR_START = /^[\s.,;:!?)]/u;
const UNCLEAR_END = /[\s=([{:,]$/u;
const ENDS_SENTENCE = /[.!?;]\s/u;

const isKnownCommand = (word: string): boolean => {
  const name = commandName(word);
  return COMMAND.has(name) || INTERPRETER.test(name);
};

const isPlain = (word: string): boolean =>
  PLAIN.test(word) && !CAPITALIZED.test(word) && !isSentenceWord(word) && !isKnownCommand(word);

// Names of commands that are also file extensions, as in `x.sh` and `x.zip`.
const EXTENSION = new Set(["git", "sh", "tar", "zip"]);

// Whether text that is not split at blanks, such as `x.Run`, `x,curl`, or a quoted argument, could name
// a second command or go on with the sentence.
const joinsWords = (word: string): boolean =>
  word
    .split(/[^\w/-]+/u)
    .some((part) => !EXTENSION.has(part) && (isSentenceWord(part) || isKnownCommand(part)));

const isClearlyQuoted = (inside: string, after: string | undefined): boolean =>
  !UNCLEAR_START.test(inside) &&
  !UNCLEAR_END.test(inside) &&
  (after === undefined || /\s/u.test(after));

// Whether a quote that is open before the match clearly closes after it, with nothing before the match
// that could be a command or a sentence of its own.
const enclosesMatch = (inside: string, rest: string, quote: string): boolean => {
  const closes = rest.indexOf(quote);
  if (closes === -1 || joinsWords(inside) || ENDS_SENTENCE.test(inside)) return false;
  const after = rest[closes + 1];
  return isClearlyQuoted(
    `${inside}x${rest.slice(0, closes)}`,
    /[.,;:!?)]/u.test(after ?? "") ? " " : after,
  );
};

interface Argument {
  text: string;
  quoted: boolean;
  // It sets an environment variable.
  variable: boolean;
}

// The words of `text`, and what stands before the match in its own word. Undefined when a quote does
// not clearly open and close an argument, or when the match is quoted beside another command.
const splitArguments = (
  text: string,
  rest: string,
): { words: Argument[]; open: string } | undefined => {
  const words: Argument[] = [];
  let word = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (/\s/u.test(ch)) {
      if (word !== "" || quoted)
        words.push({ text: word, quoted, variable: SETS_VARIABLE.test(word) });
      word = "";
      quoted = false;
    } else if (ch === '"' || ch === "'") {
      if (quoted || !OPENS_QUOTED.test(word)) return undefined;
      const closes = text.indexOf(ch, i + 1);
      // The match is inside the quotes, so they close after it.
      if (closes === -1)
        return enclosesMatch(text.slice(i + 1), rest, ch) ? { words, open: "" } : undefined;
      if (!isClearlyQuoted(text.slice(i + 1, closes), text[closes + 1])) return undefined;
      quoted = true;
      i = closes;
    } else word += ch;
  }
  return quoted ? undefined : { words, open: word };
};

// `docker run` and `kubectl exec` in a code span.
const SUBCOMMAND = /^(?:run|execute|call|invoke)$/u;

// Whether `words` are one command and its arguments. Each word has to be one, so a word, a mark, or a
// markup that this does not know ends the proof and not the command.
const isOneCommand = (
  words: readonly Argument[],
  place: "sentence" | "span",
  ran: boolean,
): boolean => {
  // A command name is due at the start, after a launcher, and after a pipe.
  let due = true;
  let named = false;
  let launcher: ReadonlySet<string> | undefined;
  // The word before tells nothing about whether it is an argument. Two in a row can be a sentence.
  let plain = false;
  for (const [i, { text, quoted, variable }] of words.entries()) {
    const before = words[i - 1]?.text ?? "";
    const next = words[i + 1];
    if (due) {
      if (quoted) return false;
      if (ASSIGNMENT.test(text) && !joinsWords(text)) continue;
      const launches = LAUNCHER.get(text);
      if (launches) [named, launcher] = [true, launches];
      else if (launcher && FLAG.test(text) && !joinsWords(text)) continue;
      else if (launcher?.has(before) && isPlain(text)) continue;
      else if (launcher && text === "|") launcher = undefined;
      else {
        const known = isKnownCommand(text) || (COMMAND_AFTER_RUN.has(text) && (ran || i > 0));
        // A name such as `echo.cat` joins two commands, and `cat` or `./cat.sh` is one.
        if (!NAME.test(text) || (/\w\.\w/u.test(text) && joinsWords(text))) return false;
        if (!known && (place !== "span" || i > 0)) return false;
        [due, named, plain] = [false, true, false];
      }
      continue;
    }
    // `LC_ALL=C` in the middle starts another command, unless a flag takes it, as in `-e LC_ALL=C`.
    if (variable && !FLAG.test(before)) return false;
    if (quoted) plain = false;
    else if (text !== "|" && !/^\w+$/u.test(text) && joinsWords(text)) return false;
    else if (FLAG.test(text) || REDIRECT.test(text)) plain = false;
    else if (text === "|") [due, launcher] = [true, undefined];
    else if (text === "--") {
      // In `cat -- x > y` it ends the options, and in "cat -- edit y" it is a dash.
      if (i !== 1 || (next && PLAIN.test(next.text) && !words[i + 2])) return false;
    } else if (text === "-") {
      if ((i !== 1 && !FLAG.test(before)) || (next && !next.quoted && PLAIN.test(next.text)))
        return false;
    } else if (REFERENCE.test(text)) plain = false;
    else if (isPlain(text)) {
      if (plain) return false;
      plain = true;
    } else if (place !== "span" || i !== 1 || !SUBCOMMAND.test(text)) return false;
  }
  // After a pipe, the match would stand where the name of the next command does.
  return named && words.at(-1)?.text !== "|";
};

// The longest command that a warning covers, so many matches on one line cost each the same.
const REACH = 1000;

// Where the command that holds a match in Markdown prose starts, for a rule that matches a path, a
// host, a variable, or a flag: directly after the last prohibition before the match, when all of the
// text between them is one command. Any other match starts at itself, so doubt keeps its severity.
export const holderStart = (file: TextFile, index: number): number => {
  const statement = statementAt(file.statements, index);
  if (statement?.kind !== "prose" || index >= statement.index + statement.text.length) return index;
  const { text } = file;
  const near = text.slice(Math.max(0, index - REACH), index);
  const before = near.slice(near.lastIndexOf("\n") + 1);
  const from = index - before.length;
  const prohibition = [...before.matchAll(PROHIBITS)].at(-1);
  if (!prohibition) return index;
  const start = prohibition.index + prohibition[0].length;
  const held = before.slice(start);
  if (/[\\`\r\u2028\u2029]/u.test(held) || !file.afterProhibition(from + start)) return index;
  // The quote or backtick around the command. The command ends where it closes.
  const around = before[start - 1]!;
  if (/["']/u.test(around) && held.includes(around)) return index;
  const place = around === "`" ? "span" : "sentence";
  const after = text.slice(index, index + REACH);
  const rest = after.slice(0, after.search(/[\n`]|$/u));
  // `(cat x > y)` and `{ cat x > y; }` in a code span.
  const lead = place === "span" ? /^(?:[({!]\s*)*/u.exec(held)![0].length : 0;
  const read = splitArguments(held.slice(lead), rest);
  if (!read || !OPENS_MATCH.test(read.open) || joinsWords(read.open)) return index;
  const ran = RUNS.test(prohibition.groups?.["verb"] ?? "");
  return isOneCommand(read.words, place, ran) ? from + start : index;
};
