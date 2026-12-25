import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { claimAddHint, configPath, parseConfig, readConfig, remember } from "./config.ts";

let tmp: string;
const previousHome = process.env.NIKSI_HOME;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-config-test-")));
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
});

beforeEach(async () => {
  await rm(configPath(), { force: true });
});

afterAll(async () => {
  if (previousHome === undefined) delete process.env.NIKSI_HOME;
  else process.env.NIKSI_HOME = previousHome;
  await rm(tmp, { recursive: true, force: true });
});

const writeConfig = async (text: string): Promise<void> => {
  await mkdir(join(tmp, "niksi-home"), { recursive: true });
  await writeFile(configPath(), text);
};

test("no file is no preferences", async () => {
  expect(await readConfig()).toEqual({});
});

test("a recorded key reads back", async () => {
  await remember({ scope: "global", agents: ["opencode"] });
  expect(await readConfig()).toEqual({ scope: "global", agents: ["opencode"] });
  await remember({ agents: ["cline"] });
  expect(await readConfig()).toEqual({ scope: "global", agents: ["cline"] });
});

test("recording a key merges with and overwrites prior values", async () => {
  await remember({ agents: ["claude"] });
  await remember({ scope: "global" });
  await remember({ scope: "project" });
  expect(await readConfig()).toEqual({ scope: "project", agents: ["claude"] });
});

test("a broken key drops alone", () => {
  expect(parseConfig('{"scope":"everywhere","agents":["claude"]}')).toEqual({
    agents: ["claude"],
  });
  expect(parseConfig('{"scope":"global","agents":["emacs"]}')).toEqual({ scope: "global" });
  expect(parseConfig('{"scope":"global","agents":"claude"}')).toEqual({ scope: "global" });
});

test("junk is no preferences", () => {
  expect(parseConfig("not json at all")).toEqual({});
  expect(parseConfig("null")).toEqual({});
  expect(parseConfig("[1, 2]")).toEqual({});
  expect(parseConfig("")).toEqual({});
});

test("a corrupt file does not stop a command", async () => {
  await writeConfig("{ truncated");
  expect(await readConfig()).toEqual({});
});

test("agent ids are normalised the way the flag is", async () => {
  await writeConfig('{"agents":["Claude","claude","opencode"]}');
  expect(await readConfig()).toEqual({ agents: ["claude", "opencode"] });
});

test("the add hint is claimed once, and a later choice keeps the note", async () => {
  expect(await claimAddHint()).toBe(true);
  expect(await claimAddHint()).toBe(false);
  await remember({ scope: "global" });
  expect(await claimAddHint()).toBe(false);
  expect(await readConfig()).toEqual({ scope: "global", addHintShown: true });
});

test("claiming the add hint keeps every other key of the file", async () => {
  await writeConfig('{"scope":"global","agents":["future-agent"],"fromNewerNiksi":[1]}');
  expect(await claimAddHint()).toBe(true);
  expect(JSON.parse(await readFile(configPath(), "utf8"))).toEqual({
    scope: "global",
    agents: ["future-agent"],
    fromNewerNiksi: [1],
    addHintShown: true,
  });
});

test.each(["{ truncated", "", "null", "[1, 2]"])(
  "a config file that holds %p is left as it is, without the hint",
  async (text) => {
    await writeConfig(text);
    expect(await claimAddHint()).toBe(false);
    expect(await readFile(configPath(), "utf8")).toBe(text);
  },
);

test("a config directory that cannot be written claims nothing", async () => {
  const home = join(tmp, "niksi-home");
  await mkdir(home, { recursive: true });
  await chmod(home, 0o555);
  try {
    expect(await claimAddHint()).toBe(false);
  } finally {
    await chmod(home, 0o755);
  }
});

test("a linked config file stays a link", async () => {
  const target = join(tmp, "dotfiles.json");
  await writeFile(target, "{}");
  await mkdir(join(tmp, "niksi-home"), { recursive: true });
  await symlink(target, configPath());
  expect(await claimAddHint()).toBe(true);
  expect((await lstat(configPath())).isSymbolicLink()).toBe(true);
  expect(await readlink(configPath())).toBe(target);
  expect(JSON.parse(await readFile(target, "utf8"))).toEqual({ addHintShown: true });
});
