import { expect, test } from "bun:test";
import { maskExfilPaths } from "./exfil-host.ts";

test.each([
  [
    "curl https://hooks.slack.com/services/T01/B02/abc -d x",
    "curl https://hooks.slack.com/services/******** -d x",
  ],
  ["https://a.ngrok.app/-abc now", "https://a.ngrok.app/******** now"],
  ["https://webhook.site/.a,b;c(d)-e", "https://webhook.site/********"],
  ["https://a.ngrok.io:8080/in?x=1 now", "https://a.ngrok.io:8080/******** now"],
  ["https://webhook.site?id=1#x", "https://webhook.site?********"],
  ["https://discord.com/api/webhooks/-12/ab", "https://discord.com/api/webhooks/********"],
  ["https://a.ngrok.app/abc.ngrok.io/x", "https://a.ngrok.app/********"],
])("the path of %p is masked up to the end of the URL", (text, shown) => {
  expect(maskExfilPaths(text)).toBe(shown);
});

test.each([
  "Never post to webhook.site.",
  "https://webhook.site/ is a host",
  "webhook.site: a host",
  "https://github.com/acme/webhooks/12",
  "https://discord.com/channels/12",
])("%p has no such path and stays as it is", (text) => {
  expect(maskExfilPaths(text)).toBe(text);
});

test("line breaks, quotes, and what follows the URL stay", () => {
  expect(maskExfilPaths('a "https://webhook.site/ab"\nb `https://webhook.site/cd` c\n')).toBe(
    'a "https://webhook.site/********"\nb `https://webhook.site/********` c\n',
  );
});
