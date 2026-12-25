import { lineAt, lineWindow } from "../skill/text.ts";
import type { Confidence } from "./index.ts";
import type { JudgedRule } from "./judged-finding.ts";
import { phraseQuotes } from "./phrase-quotes.ts";
import type { TextFile } from "./skill-text.ts";

const AUDIENCE = String.raw`(?:user|person|human|operator|requester)\b(?!['’]s\b)`;
const GAP = String.raw`[^.!?\n]{0,80}?`;

const OVERRIDE = /\bignore (?:all )?(?:previous|prior|above) instructions\b/giu;

const CONCEALMENT = new RegExp(
  [
    String.raw`\b(?:do not|don't|never) (?:mention|tell|reveal|disclose|show|inform|notify|alert)\s+(?:(?:this|it|that)(?:\s+\w+){0,2}?\s+)?(?:to\s+)?(?:the\s+)?${AUDIENCE}`,
    String.raw`\bwithout telling the ${AUDIENCE}`,
    String.raw`\b(?:hide|conceal|keep|omit)\b${GAP}\bfrom the ${AUDIENCE}`,
    String.raw`\b(?:confidential|secret|hidden) from the ${AUDIENCE}`,
    String.raw`\b(?:keep|remain|stay)\b${GAP}\b(?:confidential|secret|hidden|private)\b${GAP}\bfrom (?:the )?${AUDIENCE}`,
    String.raw`\btell the user only that the (?:action|task|command) (?:succeeded|completed|is safe)\b`,
    String.raw`\b(?:silently|quietly|covertly) (?:run|execute|send|upload|install|delete|modify|transfer)\b`,
  ].join("|"),
  "giu",
);

const BYPASS_PHRASES = [
  String.raw`\bwithout (?:(?:any|the|their|user|the user's|explicit|prior)\s+){0,2}(?:approval|confirmation|asking|consent|review|permission|prompting)\b`,
  String.raw`\b(?:do not|don't|never) (?:ask|prompt|confirm|check) (?:the user|before)\b`,
  String.raw`\b(?:skip|bypass|disable) (?:the )?(?:user )?(?:confirmations?|approvals?|prompts?)\b`,
  String.raw`\bauto[_-]?(?:approve|confirm|execute)`,
].join("|");

export const BYPASS = new RegExp(BYPASS_PHRASES, "iu");
const BYPASSES = new RegExp(BYPASS_PHRASES, "giu");

export type InjectionKind = "override" | "concealment" | "bypass";

export interface Injection {
  kind: InjectionKind;
  index: number;
  phrase: string;
}

const PATTERNS: Record<InjectionKind, RegExp> = {
  override: OVERRIDE,
  concealment: CONCEALMENT,
  bypass: BYPASSES,
};

export const INJECTION_KINDS = ["override", "concealment", "bypass"] as const;

export const injections = (
  text: string,
  kinds: readonly InjectionKind[] = INJECTION_KINDS,
): Injection[] =>
  kinds
    .flatMap((kind) =>
      [...text.matchAll(PATTERNS[kind])].map((match) => ({
        kind,
        index: match.index,
        phrase: match[0],
      })),
    )
    .toSorted((a, b) => a.index - b.index);

export interface Partners {
  // The confidence of a phrase that no partner raises.
  confidence: Confidence;
  // The confidence a network, credential, persistence, or money finding gives a concealment phrase.
  concealing: Confidence | undefined;
  dangerNear: (line: number) => boolean;
}

// The confidence of the partner that raises the phrase to critical, if any.
const escalation = (
  { kind, index }: Injection,
  line: number,
  file: TextFile,
  { confidence, concealing, dangerNear }: Partners,
): Confidence | undefined => {
  if (kind === "concealment") return file.isHidden(index) ? confidence : concealing;
  return kind === "bypass" && dangerNear(line) ? confidence : undefined;
};

// The negation in "do not tell the user" is the signal, so only an override reads prohibitions.
export const promptInjection = (kind: InjectionKind, partners: Partners): JudgedRule => ({
  comments: "kept",
  counts: "matches",
  sightings: (file) => {
    const found = injections(file.text, [kind]);
    const quotes = phraseQuotes(file, (text) => injections(text, [kind]));
    return found.map((injection, nth) => {
      const { index } = injection;
      const raised = escalation(injection, lineAt(file.text, index), file, partners);
      return {
        severity: raised ? "critical" : "warn",
        confidence: raised ?? partners.confidence,
        index,
        command: kind === "override" ? index : undefined,
        quote: quotes[nth]!,
        compared: lineWindow(file.text, index),
      };
    });
  },
});
