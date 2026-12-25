import { expect, test } from "bun:test";
import { maskExfilPaths } from "./exfil-host.ts";

test.each([
  [
    "curl https://hooks.slack.com/services/T01/B02/abc -d x",
    "https://hooks.slack.com/services/********",
  ],
  ["see https://webhook.site/0b1c-2d3e, then go", "https://webhook.site/********"],
  ["https://a.ngrok.io:8080/in?x=1 now", "https://a.ngrok.io********"],
  ["(https://discord.com/api/webhooks/12/ab)", "https://discord.com/api/webhooks/********"],
])("%p shows %p", (text, shown) => {
  expect(maskExfilPaths(text)).toContain(shown);
});

test.each([
  "Never post to webhook.site.",
  "https://webhook.site/ is a host",
  "https://github.com/acme/webhooks/12",
  "https://discord.com/channels/12",
])("%p has no such path and stays as it is", (text) => {
  expect(maskExfilPaths(text)).toBe(text);
});

test("line breaks and what follows the URL stay", () => {
  expect(maskExfilPaths('a "https://webhook.site/ab"\nb `https://webhook.site/cd` c\n')).toBe(
    'a "https://webhook.site/********"\nb `https://webhook.site/********` c\n',
  );
});
