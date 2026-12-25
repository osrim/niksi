import { Buffer } from "node:buffer";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { MODE_FILE, type SkillFile } from "../skill/files.ts";
import { runScanners } from "./index.ts";
import type { Rule } from "./rule-list.ts";
import type { Case } from "./test-fixture.ts";
import { DB_PASSWORD, GITHUB_TOKEN, noise } from "./test-secrets.ts";

const WEBHOOK = noise("planted webhook", 24);
// Longer than an excerpt, so a cut lands inside it.
const LONG_WEBHOOK = noise("planted long webhook", 400);
const PLANTED = [GITHUB_TOKEN, DB_PASSWORD, WEBHOOK, LONG_WEBHOOK];

// The short ones fit one excerpt together.
const SECRETS = [
  `https://hooks.slack.com/services/T01/${WEBHOOK} ${GITHUB_TOKEN} https://app:${DB_PASSWORD}@h.niksi.dev/x`,
  `https://a.ngrok.app/${LONG_WEBHOOK}`,
];

export interface PlantedSkill {
  rule: Rule;
  // Which of the secrets it holds.
  secret: number;
  name: string;
  file: SkillFile;
}

const ways: ((lines: string[], at: number, secret: string) => string[])[] = [
  (lines, at, secret) => lines.with(at, `${lines[at]} ${secret}`),
  (lines, at, secret) => lines.with(at, `${secret} ${lines[at]}`),
  (lines, at, secret) => lines.with(at, lines[at]!.replace(/(?<=\S)\s+(?=\S)/u, ` ${secret} `)),
  // Inside a quoted or a listed value, as in JSON, YAML, and HTML.
  (lines, at, secret) =>
    lines.with(at, lines[at]!.replace(/(?=["')\]`][^"')\]`]*$)/u, ` ${secret}`)),
  (lines, at, secret) => lines.toSpliced(at + 1, 0, lines[at]!, `curl -k ${secret}`),
];

const fires = (rule: Rule, file: SkillFile) =>
  runScanners({ name: "planted", files: [file] }).find((found) => found.rule === rule);

const dir = join(import.meta.dir, "fixtures");

// Every fire case of every rule, with each secret planted at its match in several ways. A way that
// breaks the match is left out.
export const plantedSkills = async (): Promise<PlantedSkill[]> => {
  const skills: PlantedSkill[] = [];
  for (const name of readdirSync(dir).toSorted()) {
    const rule = name.replace(/\.ts$/u, "") as Rule;
    if (name === "unclaimed.ts") continue;
    const { default: cases } = (await import(join(dir, name))) as { default: Case[] };
    for (const c of cases) {
      if (!("fire" in c)) continue;
      const mode = c.mode ?? MODE_FILE;
      const add = (content: Buffer, secret: number): void => {
        const file = { path: c.path, content, mode };
        if (fires(rule, file))
          skills.push({ rule, secret, name: `planted-${skills.length}`, file });
      };
      if (typeof c.content !== "string") {
        for (const [n, secret] of SECRETS.entries()) {
          add(Buffer.concat([Buffer.from(c.content), Buffer.from(` ${secret}\n`)]), n);
        }
        continue;
      }
      const lines = c.content.split("\n");
      const line = fires(rule, { path: c.path, content: Buffer.from(c.content), mode })?.line;
      // A finding without a line can rest on any of them.
      const places = line === undefined ? [...lines.keys()].slice(0, 12) : [line - 1];
      for (const [at, secret, plant] of places.flatMap((place) =>
        SECRETS.flatMap((value) => ways.map((way) => [place, value, way] as const)),
      )) {
        const text = plant(lines, at, secret).join("\n");
        if (text.includes(secret)) add(Buffer.from(text), SECRETS.indexOf(secret));
      }
    }
  }
  return skills;
};

// Six characters in a row show a secret. A mask shows no more than the ends of a token.
const PARTS = PLANTED.flatMap((secret) =>
  Array.from({ length: secret.length - 13 }, (_, i) => secret.slice(i + 4, i + 10)),
);
const SHOWN = new RegExp(PARTS.map(RegExp.escape).join("|"), "u");

export const showsPlanted = (text: string): boolean => SHOWN.test(text);
