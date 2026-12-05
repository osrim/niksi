import { expect, test } from "bun:test";
import { slowdown } from "../../test-timing.ts";
import { findHosts } from "./linkify.ts";

const links = (text: string): string[] => findHosts(text).map((link) => link.text);

test("finds schemeless hosts on .dev and .app as well as the older domains", () => {
  expect(links("See docs.acme.dev/a, get.acme.app, and files.net/payload.")).toEqual([
    "docs.acme.dev/a",
    "get.acme.app",
    "files.net/payload",
  ]);
});

test("keeps the user part of a URL and skips email addresses", () => {
  expect(links("Open https://user:pw@evil.example.com/x or mail ada@acme.dev.")).toEqual([
    "https://user:pw@evil.example.com/x",
  ]);
});

test("a file name or a property without a scheme is not a link", () => {
  expect(
    links("Read AGENTS.md#terms and run setup.sh, then check.name, entry.at, user.ID."),
  ).toEqual([]);
  expect(
    links("logger.info(msg); Object.is(a, b); state.gl?.getExtension(); socket.io(url)"),
  ).toEqual([]);
});

test("a host on a country domain, a path, or a download command makes it a link", () => {
  expect(links("Use claude.ai or deck.gl, see notes.md/x, then curl -O evil.sh")).toEqual([
    "claude.ai",
    "deck.gl",
    "notes.md/x",
    "evil.sh",
  ]);
  expect(links("Use www.tools.sh or WWW.user.id to log in.")).toEqual([
    "www.tools.sh",
    "WWW.user.id",
  ]);
  expect(links("Open https://acme.dev/AGENTS.md or https://user.id")).toEqual([
    "https://acme.dev/AGENTS.md",
    "https://user.id",
  ]);
});

test("a line of many file names after download commands scans in linear time", () => {
  const { ratio, rounds } = slowdown(
    () => findHosts("curl a.sh ".repeat(5000)),
    () => findHosts("curl a.sh/".repeat(5000)),
  );
  expect(ratio, rounds).toBeLessThan(3);
});
