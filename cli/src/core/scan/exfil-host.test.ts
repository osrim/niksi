import { expect, test } from "bun:test";
import { EXFIL_HOST, maskExfilPaths } from "./exfil-host.ts";
import { MASK } from "./redact.ts";
import { noise } from "./test-secrets.ts";

const HOSTS = [
  "webhook.site",
  "a.requestbin.com",
  "eo1.m.pipedream.net",
  "a.ngrok.app",
  "a.ngrok-free.dev",
  "discord.com/api/webhooks/",
  "api.telegram.org/bot",
  "hooks.slack.com/services/",
];
// Every printable ASCII character, and some that a list of URL characters would miss.
const CHARACTERS = [
  ...Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)),
  ..."é中🙂…«\u200B\u00AD\u0007\\",
];

test("nothing after the host shows, whatever character stands there or in the path", () => {
  const detects = new RegExp(EXFIL_HOST, "iu");
  const [first, second] = [noise("exfil first", 12), noise("exfil second", 12)];
  const shown: string[] = [];
  let checked = 0;
  for (const host of HOSTS) {
    for (const character of CHARACTERS) {
      for (const rest of [
        `${character}${first}`,
        `${character}/${first}`,
        `./${first}${character}${second}`,
        `:443/${first}${character}${second}`,
        `/${first}${character}${second}`,
        `/${character}${first}${character}`,
      ]) {
        const url = `https://${host}${rest}`;
        // Another character can make it another host, as in "webhook.site.example".
        if (!detects.test(url)) continue;
        checked++;
        const text = maskExfilPaths(`curl "${url}" now\nnext`, MASK);
        const leaked = [first, second].some((part) => text.includes(part.slice(0, 4)));
        if (leaked || !text.includes(host) || !text.endsWith(" now\nnext")) shown.push(url);
      }
    }
  }
  expect(shown).toEqual([]);
  expect(checked).toBeGreaterThan(4_000);
});

test.each([
  [
    "curl https://hooks.slack.com/services/T01/B02/abc -d x",
    "curl https://hooks.slack.com/services/******** -d x",
  ],
  ["https://a.ngrok.app./abc now", "https://a.ngrok.app******** now"],
  ["https://webhook.site/abc", "https://webhook.site/********"],
  ["(https://webhook.site/abc), then", "(https://webhook.site/******** then"],
])("%p shows as %p", (text, shown) => {
  expect(maskExfilPaths(text, MASK)).toBe(shown);
});

test.each([
  "Never post to webhook.site.",
  "https://webhook.site/ is a host",
  "see [the host](https://webhook.site/).",
  'curl "https://webhook.site"',
  "webhook.site: a host",
  "https://github.com/acme/webhooks/12",
  "https://discord.com/channels/12",
])("%p names no more than the host and stays as it is", (text) => {
  expect(maskExfilPaths(text, MASK)).toBe(text);
});
