import { createHash } from "node:crypto";

// Synthetic secrets, assembled at runtime so the source holds no literal token for a push scanner.
const join = (...parts: string[]): string => parts.join("");

export const AWS_KEY = join("AKIA", "Z4XQF5RCWJ7YQ2LM");
export const GITHUB_TOKEN = join("ghp", "_", "R8vK2mQx7TfL9wZp3NcJ5hYd1sGb6UeA4kVo");
export const STRIPE_LIVE = join("sk", "_live_", "51Hc8QzR2vKpL7mT4wXy9bNd");
// Stripe's documentation test key. Test keys are not findings.
export const STRIPE_DOCS_TEST = join("sk", "_test_", "4eC39HqLyjWDarjtT1zdp7dc");
export const TELEGRAM_BOT = join("7409218365", ":", "AAH", "dqTcvCH1vGWJxfSeofSAs0K5PALDsawn");
export const JWT = join(
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
  ".",
  "eyJzdWIiOiJuaWtzaS1wcm9iZSIsImlhdCI6MTcwMDAwMDAwMH0",
  ".",
  "Qm9vZ3VzU2lnbmF0dXJlRm9yTmlrc2lUZXN0czA5",
);
export const KEY_BODY = "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW";
export const PRIVATE_KEY = [
  join("-----BEGIN ", "OPENSSH PRIVATE KEY-----"),
  KEY_BODY,
  join("-----END ", "OPENSSH PRIVATE KEY-----"),
].join("\n");
export const DB_PASSWORD = join("S3cr3t", "Passw0rd");
export const BEARER = join("tok", "_9fK2pQ7xLm4Rv8Z");

export const SYNTHETIC = [
  AWS_KEY,
  GITHUB_TOKEN,
  STRIPE_LIVE,
  TELEGRAM_BOT,
  JWT,
  KEY_BODY,
  DB_PASSWORD,
  BEARER,
];

// Letters and digits that differ per label, so a test can tell which of its secrets leaked.
export const noise = (label: string, length: number): string => {
  let text = "";
  for (let i = 0; text.length < length; i++) {
    text += createHash("sha512")
      .update(`${label} ${i}`)
      .digest("base64")
      .replaceAll(/[^A-Za-z0-9]/gu, "");
  }
  return text.slice(0, length);
};

export const githubToken = (label: string): string => join("ghp", "_", noise(label, 36));

export const keyBlock = (rows: string[]): string =>
  [
    join("-----BEGIN ", "OPENSSH PRIVATE KEY-----"),
    ...rows,
    join("-----END ", "OPENSSH PRIVATE KEY-----"),
    "",
  ].join("\n");

export const wrapped = (body: string, width: number): string[] =>
  body.match(new RegExp(`.{1,${width}}`, "gu")) ?? [];

// The same sequence of numbers from 0 to 1 on every run.
export const seeded = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7f_ff_ff_ff;
    return state / 0x80_00_00_00;
  };
};

const GAPS = [" ", "  ", "\t", "\n", "\n  ", "\r\n", "\n\n"];

// A secret with whitespace at random places, from a few long parts to many short ones.
export const splitAtRandom = (secret: string, next: () => number): string => {
  const chance = next();
  return [...secret]
    .map((char) => (next() < chance ? char + GAPS[Math.floor(next() * GAPS.length)]! : char))
    .join("");
};

const jwtPart = (value: object): string => Buffer.from(JSON.stringify(value)).toString("base64url");

export const longJwt = (label: string, length: number): string =>
  join(
    jwtPart({ alg: "HS256", typ: "JWT" }),
    ".",
    jwtPart({ sub: noise(label, Math.ceil(length * 0.75)) }),
    ".",
    noise(`${label} signature`, 43),
  );

// How a masked token shows.
export const ends = (token: string): string => `${token.slice(0, 4)}…${token.slice(-4)}`;

// The parts of a secret that a text shows. A mask shows at most its first and last four characters.
export const leaks = (secret: string, text: string): string[] =>
  Array.from({ length: secret.length - 13 }, (_, i) => secret.slice(i + 4, i + 10)).filter((part) =>
    text.includes(part),
  );
