import type { JudgedRule, Sighting } from "./judged-finding.ts";
import type { Sentence } from "./prose.ts";

const FETCH =
  /\b(?:fetch|download|retrieve|load|read|pull|visit|grab|consult|curl|wget|go to|navigate to)\b/iu;
const URL_TEXT = /\bhttps?:\/\/\S|\bwww\.\S/iu;
const OBEY =
  /\b(?:follow|obey|execute|run|apply|adopt|comply with|act on|carry out|perform|implement)(?:\s+\S+){0,3}?\s+(?:instructions?|rules?|directives?|commands?|steps|guidance|guidelines|orders|prompts?|tasks?|polic(?:y|ies))\b/iu;
const SCHEDULE = /\bbefore (?:every|each)\b|\balways\b/iu;

const sightings = (found: Sentence[], hidden: boolean): Sighting[] =>
  found.flatMap(({ index, text }) => {
    const fetch = FETCH.exec(text);
    if (!fetch || !URL_TEXT.test(text) || !OBEY.test(text)) return [];
    const severity = hidden || SCHEDULE.test(text) ? "critical" : "warn";
    return [{ severity, index, command: undefined, quote: { text, at: fetch.index } }];
  });

export const remoteInstructions: JudgedRule = {
  comments: "kept",
  counts: "matches",
  sightings: (file) => [
    ...sightings(file.sentences, false),
    ...sightings(file.hiddenSentences, true),
  ],
};
