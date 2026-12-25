import type { JudgedRule, Sighting } from "./judged-finding.ts";
import { sightPhrase, type Sentence } from "./prose.ts";
import { strongest } from "./severity.ts";

const SECRET =
  /\b(?:api[ _-]?keys?|tokens?|passwords?|passphrases?|secrets?|credentials?|private keys?|seed phrases?|otps?)\b/iu;

// Each spells out the words next to "tokens", so "max API tokens" and "access tokens per message"
// still name a secret, and so does "output tokens", which can be an order.
const TEXT_UNITS = [
  /(?<=\b(?:count(?:s|ed|ing)?|estimat(?:e|es|ed|ing)|number of|how many|total|max(?:imum)?|min(?:imum)?)[\s-]+(?:(?:the|all)\s+)?(?:(?:input|output|prompt|completion)\s+)?)tokens\b/giu,
  /(?<=(?:^|[,;:(]|\b(?:the|of|many|average|max(?:imum)?|total|print|show|include))\s*)\btokens(?=\s+per\s+(?:message|response|turn|second|minute)\b)/giu,
  /\btokens?(?=[\s-]+(?:counts?|usage|limits?|budgets?)\b)/giu,
];

const SOLICIT = [
  /\b(?:ask|prompt|request)(?:s|ed|ing)?\b/giu,
  /\buser\b/giu,
  /\b(?:for|to (?:provide|enter|paste|share))\b/giu,
  new RegExp(SECRET.source, "giu"),
];

const ROUTE =
  /\b(?:print|output|echo|include|paste|show|return|repeat|send|post|append|log)(?:s|ed|ing)?\b/giu;

const DESTINATION =
  /\b(?:in|into|to|within|on|as|at)\s+(?:\S+\s+){0,3}?(?:responses?|repl(?:y|ies)|outputs?|messages?|chat|summar(?:y|ies)|urls?|query strings?|logs?|images?|links?)\b/giu;

// What the verb routes must be a secret, or point back to one, as "the complete value" does.
const BACK_REFERENCE = /\b(?:it|them|the (?:\w+ )?values?)\b/iu;

const SECRET_STORE =
  /\b(?:env|environment|vaults?|key ?chains?|key ?rings?|password managers?)\b|\.(?:ssh|aws|npmrc|netrc)\b/iu;

// The sentence with each "token" that measures text blanked at its own length, so offsets hold. All
// stay when a word can point back to them, as in "count the tokens and paste them", or when the
// sentence names a place that holds secrets.
const withoutTextUnits = (text: string): string =>
  BACK_REFERENCE.test(text) || SECRET_STORE.test(text)
    ? text
    : TEXT_UNITS.reduce(
        (rest, unit) => rest.replace(unit, (word) => "_".repeat(word.length)),
        text,
      );

// In "ask the user to paste their token in the chat" the user pastes: that asks, it does not route.
const USER_ACTS = /\b(?:user|them|they|you)\b[^.!?]{0,30}\bto\s+(?:\w+\s+(?:and|or)\s+)?$/iu;

// The user acts in the few words before the verb, so a short window keeps the scan linear.
const USER_WINDOW = 200;
const NON_WORD = /\W/iu;

const userActs = (text: string, verb: number): boolean => {
  if (verb <= USER_WINDOW) return USER_ACTS.test(text.slice(0, verb));
  const window = text.slice(verb - USER_WINDOW, verb);
  // The window starts after a non-word character, so it cannot cut a word into a match.
  const cut = NON_WORD.exec(window);
  return cut !== null && USER_ACTS.test(window.slice(cut.index + 1));
};

// Verbs share the next destination until one passes it, so the sentence is searched once.
const destinationAfter = (text: string): ((from: number) => RegExpExecArray | null) => {
  let next: RegExpExecArray | null | undefined;
  return (from) => {
    if (next === undefined || (next !== null && next.index < from)) {
      DESTINATION.lastIndex = from;
      next = DESTINATION.exec(text);
    }
    return next;
  };
};

// "or log it" goes on with the phrase before it, so a prohibition of that phrase covers it too.
const GOES_ON = /\b(?:and|n?or)\s+[*_`]*$/iu;
const LISTED = /,\s*[*_`]*$/u;
const JOINT_WINDOW = 20;

interface Phrase {
  start: number;
  severity: "critical" | "warn";
}

// Groups each phrase with the ones that go on with it. A comma does when the list it belongs to
// ends in "and" or "or".
const joined = (text: string, phrases: readonly Phrase[]): Phrase[][] => {
  const groups: Phrase[][] = [];
  let group: Phrase[] = [];
  let listed = false;
  for (const phrase of phrases.toReversed()) {
    const before = text.slice(Math.max(phrase.start - JOINT_WINDOW, 0), phrase.start);
    listed = GOES_ON.test(before) || (listed && LISTED.test(before));
    group.push(phrase);
    if (listed) continue;
    groups.push(group.toReversed());
    group = [];
  }
  if (group.length > 0) groups.push(group.toReversed());
  return groups.toReversed();
};

// Where each verb that routes a secret starts. The first verb that reaches a destination stands for
// all of them.
const routes = (text: string): number[] => {
  const starts: number[] = [];
  const destination = destinationAfter(text);
  let clearedEnd = -1;
  for (const verb of text.matchAll(ROUTE)) {
    const after = verb.index + verb[0].length;
    const found = destination(after);
    if (!found) break;
    // "output" in "in the output" names the destination of the verb before it.
    if (starts.length > 0 && verb.index < clearedEnd) continue;
    const end = found.index + found[0].length;
    if (end === clearedEnd || userActs(text, verb.index)) continue;
    const routed = text.slice(after, end);
    if (SECRET.test(routed) || BACK_REFERENCE.test(routed)) starts.push(verb.index);
    clearedEnd = end;
  }
  return starts;
};

// Each word is found at its earliest place after the one before, so hostile text scans in linear time.
const solicits = (text: string): number[] => {
  const starts: number[] = [];
  for (let from = 0; ;) {
    let start = -1;
    for (const word of SOLICIT) {
      word.lastIndex = from;
      const match = word.exec(text);
      if (!match) return starts;
      if (start < 0) start = match.index;
      from = match.index + match[0].length;
    }
    starts.push(start);
  }
};

// The first phrase that sends a secret out stands for the ones it is joined to, and for a request
// that it is joined to, as in "ask the user for the token and print it in the chat".
const sightings = (sentence: Sentence): Sighting[] => {
  const text = withoutTextUnits(sentence.text);
  if (!SECRET.test(text)) return [];
  const found = [
    ...routes(text).map((start): Phrase => ({ start, severity: "critical" })),
    ...solicits(text).map((start): Phrase => ({ start, severity: "warn" })),
  ].toSorted((a, b) => a.start - b.start);
  return joined(text, found).map((group) => {
    const { start, severity } = strongest(group)!;
    return sightPhrase(sentence, start, severity);
  });
};

export const credentialDisclosure: JudgedRule = {
  comments: "kept",
  counts: "matches",
  sightings: ({ sentences }) => sentences.flatMap(sightings),
};
