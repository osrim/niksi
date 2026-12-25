import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm, readFile, writeFile, mkdir, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  emptyLock,
  filterLock,
  isApproved,
  loadLock,
  LockfileConflictError,
  LockfileError,
  parseLock,
  placementOf,
  recordLinkAgents,
  readLock,
  serializeLock,
  splitDisabled,
  writeLock,
  type LockEntry,
  type Lockfile,
} from "./lockfile.ts";
import { lockPath, projectRoot } from "../paths.ts";
import { readDoc } from "../../test-docs.ts";
import { captureEnv } from "../../test-env.ts";

let tmp: string;

const restoreEnv = captureEnv("NIKSI_HOME");

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-lock-test-")));
  process.env.NIKSI_HOME = join(tmp, "niksi-home");
});

afterAll(async () => {
  restoreEnv();
  await rm(tmp, { recursive: true, force: true });
});

const integrity = "sha256-//////////////////////////////////////////8=";

const entry = {
  source: "https://github.com/o/r",
  branch: "main",
  path: "skills/tdd",
  commit: "a".repeat(40),
  integrity,
  track: "auto" as const,
};

const lockWithEntryA = (extra: string): string =>
  `{"lockfileVersion":1,"skills":{"a":{"source":"https://github.com/o/r","path":"","integrity":"${integrity}","track":"auto"${extra}}}}`;

const local = {
  source: "local:./skills/mine",
  path: "",
  integrity,
  track: "auto" as const,
};

const inDir = async <T>(dir: string, fn: () => T | Promise<T>): Promise<T> => {
  const prev = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(prev);
  }
};

const writeGlobal = (lock: Lockfile): Promise<void> =>
  writeLock({ file: lockPath("global"), lock });

interface XdgLockPaths {
  config: string;
  data: string;
}

const withXdgRoots = async <T>(
  name: string,
  fn: (paths: XdgLockPaths) => T | Promise<T>,
): Promise<T> => {
  const restore = captureEnv("NIKSI_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME");
  const root = join(tmp, name);
  delete process.env.NIKSI_HOME;
  process.env.XDG_CONFIG_HOME = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");
  try {
    return await fn({
      config: join(root, "config", "niksi", "niksi-lock.json"),
      data: join(root, "data", "niksi", "niksi-lock.json"),
    });
  } finally {
    restore();
  }
};

test("missing lockfile reads as empty", async () => {
  expect(await readLock("global")).toEqual(emptyLock());
});

test("a lockfile in the data directory is not the global lockfile", async () => {
  await withXdgRoots("data-lockfile", async ({ config, data }) => {
    await mkdir(dirname(data), { recursive: true });
    const old = serializeLock({ lockfileVersion: 2, skills: { tdd: entry } });
    await writeFile(data, old);

    const loaded = await loadLock("global");
    expect(loaded.file).toBe(config);
    expect(loaded.exists).toBe(false);
    loaded.lock.skills["mine"] = local;
    await writeLock(loaded);

    expect(await readFile(config, "utf8")).toContain('"mine"');
    expect(await readFile(data, "utf8")).toBe(old);
  });
});

test("a new global lockfile is created at the config path", async () => {
  await withXdgRoots("new", async ({ config, data }) => {
    const loaded = await loadLock("global");
    expect(loaded.file).toBe(config);
    loaded.lock.skills["tdd"] = entry;
    await writeLock(loaded);

    expect(existsSync(config)).toBe(true);
    expect(existsSync(data)).toBe(false);
  });
});

test("loadLock says whether the lockfile exists, and an empty file exists", async () => {
  await withXdgRoots("exists", async ({ config }) => {
    expect((await loadLock("global")).exists).toBe(false);
    await mkdir(dirname(config), { recursive: true });
    await writeFile(config, "");

    const loaded = await loadLock("global");
    expect(loaded.exists).toBe(true);
    expect(loaded.lock).toEqual(emptyLock());
  });
});

test("an existing config-path global lockfile is loaded", async () => {
  await withXdgRoots("config", async ({ config }) => {
    await mkdir(dirname(config), { recursive: true });
    await writeFile(config, serializeLock({ lockfileVersion: 2, skills: { tdd: entry } }));

    const loaded = await loadLock("global");
    expect(loaded.file).toBe(config);
    expect(loaded.lock.skills["tdd"]).toEqual(entry);
  });
});

test("a global parse error names the lockfile", async () => {
  await withXdgRoots("config-error", async ({ config }) => {
    await mkdir(dirname(config), { recursive: true });
    await writeFile(config, "not json");
    await expect(loadLock("global")).rejects.toThrow(`${config}:`);
  });
});

test("roundtrip preserves entries; entries are sorted by name; keys in entry order", async () => {
  const lock: Lockfile = {
    lockfileVersion: 2,
    skills: {
      zeta: { ...entry, tag: "v1.2.0" },
      alpha: { ...entry, track: "pin", pinnedAs: "v1" },
      bare: { ...entry, path: "" },
      mine: local,
    },
  };
  await writeGlobal(lock);
  expect(await readLock("global")).toEqual(lock);

  const raw = await readFile(lockPath("global"), "utf8");
  expect(JSON.parse(raw)).toEqual({
    lockfileVersion: 2,
    skills: {
      alpha: {
        source: entry.source,
        branch: "main",
        path: "skills/tdd",
        commit: entry.commit,
        integrity,
        track: "pin",
        pinnedAs: "v1",
      },
      bare: {
        source: entry.source,
        branch: "main",
        path: "",
        commit: entry.commit,
        integrity,
        track: "auto",
      },
      mine: {
        source: "local:./skills/mine",
        path: "",
        integrity,
        track: "auto",
      },
      zeta: {
        source: entry.source,
        branch: "main",
        path: "skills/tdd",
        commit: entry.commit,
        integrity,
        track: "auto",
        tag: "v1.2.0",
      },
    },
  });
  expect(raw.startsWith('{\n  "lockfileVersion": 2,')).toBe(true);
  expect(raw.indexOf("alpha")).toBeLessThan(raw.indexOf("zeta"));
  expect(raw.endsWith("\n")).toBe(true);
  expect(raw).not.toContain("null");
  const keys = Object.keys(
    (JSON.parse(raw) as { skills: Record<string, object> }).skills["alpha"]!,
  );
  expect(keys).toEqual(["source", "branch", "path", "commit", "integrity", "track", "pinnedAs"]);
  const localKeys = Object.keys(
    (JSON.parse(raw) as { skills: Record<string, object> }).skills["mine"]!,
  );
  expect(localKeys).toEqual(["source", "path", "integrity", "track"]);
});

test("integer-index skill names are written first, in numeric order", () => {
  const lock: Lockfile = {
    lockfileVersion: 2,
    skills: { a: entry, "10": entry, "2": entry, "01": entry },
  };
  const raw = serializeLock(lock);
  const names = ['"2"', '"10"', '"01"', '"a"'].map((name) => raw.indexOf(`${name}: {`));
  expect(names).not.toContain(-1);
  expect(names).toEqual(names.toSorted((x, y) => x - y));
});

test("a copy entry keeps copy and agents through a round trip, in the documented key order", async () => {
  const copy = { ...entry, copy: true as const, agents: ["claude", "universal"] as const };
  await writeGlobal({
    lockfileVersion: 2,
    skills: { tdd: { ...copy, agents: [...copy.agents] } },
  });
  const read = await readLock("global");
  expect(read.skills["tdd"]).toEqual({ ...copy, agents: [...copy.agents] });
  const raw = await readFile(lockPath("global"), "utf8");
  const keys = Object.keys((JSON.parse(raw) as { skills: Record<string, object> }).skills["tdd"]!);
  expect(keys).toEqual([
    "source",
    "branch",
    "path",
    "commit",
    "integrity",
    "track",
    "copy",
    "agents",
  ]);
  await writeGlobal({ lockfileVersion: 2, skills: { tdd: entry } });
  expect(await readFile(lockPath("global"), "utf8")).not.toContain("copy");
});

test("a path copy survives serialization with one project-relative placement", () => {
  const lock: Lockfile = {
    lockfileVersion: 2,
    skills: {
      tdd: { ...entry, copy: true, copyPath: "custom-directory" },
    },
  };

  expect(parseLock(serializeLock(lock), "niksi-lock.json")).toEqual(lock);
  expect(Object.keys(JSON.parse(serializeLock(lock)).skills.tdd)).toEqual([
    "source",
    "branch",
    "path",
    "commit",
    "integrity",
    "track",
    "copy",
    "copyPath",
  ]);
});

test("isApproved matches only the exact (source, path, integrity) entry; the commit is not part of it", () => {
  const lock: Lockfile = { lockfileVersion: 2, skills: { tdd: entry } };
  const at = { source: entry.source, path: entry.path, integrity };
  expect(isApproved(lock, "tdd", at)).toBe(true);
  expect(isApproved(lock, "other", at)).toBe(false);
  expect(
    isApproved(lock, "tdd", {
      ...at,
      integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    }),
  ).toBe(false);
  expect(isApproved(lock, "tdd", { ...at, source: "https://github.com/o/fork" })).toBe(false);
  expect(isApproved(lock, "tdd", { ...at, path: "" })).toBe(false);
  const moved: Lockfile = {
    lockfileVersion: 2,
    skills: { tdd: { ...entry, commit: "b".repeat(40) } },
  };
  expect(isApproved(moved, "tdd", at)).toBe(true);
});

const OBJECT_PROPERTY_NAMES = ["__proto__", "constructor", "toString", "valueOf"];

test("skills named after Object properties survive parse, split, and serialization", () => {
  const skills = OBJECT_PROPERTY_NAMES.map((name) => `"${name}":${JSON.stringify(entry)}`);
  const text = `{"lockfileVersion":2,"skills":{${skills.join(",")}}}`;
  const lock = parseLock(text, "niksi-lock.json");
  expect(Object.keys(lock.skills).toSorted()).toEqual(OBJECT_PROPERTY_NAMES.toSorted());
  expect(lock.skills["__proto__"]).toEqual(entry);
  const { enabled } = splitDisabled(lock);
  expect(Object.keys(enabled.skills).toSorted()).toEqual(OBJECT_PROPERTY_NAMES.toSorted());
  const written = parseLock(serializeLock(enabled), "niksi-lock.json");
  expect(Object.keys(written.skills).toSorted()).toEqual(OBJECT_PROPERTY_NAMES.toSorted());
});

test("an invalid entry named after an Object property names the file and the skill", () => {
  const text = `{"lockfileVersion":2,"skills":{"__proto__":${JSON.stringify({ ...entry, track: "x" })}}}`;
  expect(() => parseLock(text, "niksi-lock.json")).toThrow(
    'niksi-lock.json: __proto__: unknown track "x", expected auto or pin',
  );
});

test("an empty lockfile records no skill named after an Object property", () => {
  const at = { source: entry.source, path: entry.path, integrity };
  for (const lock of [emptyLock(), parseLock("", "niksi-lock.json")]) {
    for (const name of OBJECT_PROPERTY_NAMES) {
      expect(lock.skills[name]).toBeUndefined();
      expect(isApproved(lock, name, at)).toBe(false);
    }
  }
});

test("filterLock keeps the chosen entries and still records no Object property", () => {
  const lock = parseLock(
    JSON.stringify({ lockfileVersion: 2, skills: { tdd: entry, mine: local } }),
    "niksi-lock.json",
  );
  const kept = filterLock(lock, (recorded) => recorded.source === entry.source);
  expect(Object.keys(kept.skills)).toEqual(["tdd"]);
  for (const name of OBJECT_PROPERTY_NAMES) expect(kept.skills[name]).toBeUndefined();
});

test("isApproved matches a local skill by its directory, whichever shape recorded it", () => {
  const prev = process.cwd();
  process.chdir(tmp);
  try {
    const recorded = { ...entry, source: "local:./skills/demo", path: "" };
    const lock: Lockfile = { lockfileVersion: 2, skills: { demo: recorded } };
    const at = { source: "local:.", path: "skills/demo", integrity: recorded.integrity };
    expect(isApproved(lock, "demo", at)).toBe(true);
    expect(isApproved(lock, "demo", { ...at, path: "skills/other" })).toBe(false);
  } finally {
    process.chdir(prev);
  }
});

test("isApproved does not see a entry from the other scope", async () => {
  const at = { source: entry.source, path: entry.path, integrity };
  await writeGlobal({ lockfileVersion: 2, skills: { tdd: entry } });
  expect(isApproved(await readLock("global"), "tdd", at)).toBe(true);

  const dir = join(tmp, "scoped");
  await mkdir(dir, { recursive: true });
  await inDir(dir, async () => {
    expect(isApproved(await readLock("project"), "tdd", at)).toBe(false);
  });
});

test("parse errors: bad version, unparseable JSON, bad track, missing or non-SRI integrity", () => {
  expect(() => parseLock('{"lockfileVersion":9,"skills":{}}', "f")).toThrow(
    "unsupported lockfile version 9",
  );
  expect(() => parseLock('{"lockfileVersion":"2","skills":{}}', "f")).toThrow(
    'f: unsupported lockfile version "2"',
  );
  expect(() => parseLock('{"skills":{}}', "f")).toThrow(/^f: missing lockfileVersion$/u);
  expect(() => parseLock("not json", "f")).toThrow("f:");
  expect(() => parseLock('{"lockfileVersion":1,"skills":{"a":{"track":"nope"}}}', "f")).toThrow(
    'f: a: unknown track "nope", expected auto or pin',
  );
  expect(() => parseLock('{"lockfileVersion":2,"skills":{"a":{}}}', "f")).toThrow(
    /^f: a: missing track, expected auto or pin$/u,
  );
  expect(() =>
    parseLock(
      `{"lockfileVersion":1,"skills":{"a":{"source":"https://github.com/o/r","branch":"main","path":"","sha":"${"a".repeat(40)}","track":"auto"}}}`,
      "niksi-lock.json",
    ),
  ).toThrow("niksi-lock.json: a: missing integrity");
  expect(() =>
    parseLock(
      `{"lockfileVersion":1,"skills":{"a":{"source":"https://github.com/o/r","path":"","integrity":"sha256:${"f".repeat(64)}","track":"auto"}}}`,
      "niksi-lock.json",
    ),
  ).toThrow("niksi-lock.json: a: integrity must be sha256-<base64>");
  expect(parseLock("", "f")).toEqual(emptyLock());
});

const parseFailure = (text: string): unknown => {
  try {
    return parseLock(text, "niksi-lock.json");
  } catch (e) {
    return e;
  }
};

test.each([
  ["merge", "<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> theirs\n"],
  ["diff3", "{\n<<<<<<< HEAD\n||||||| 1a2b3c4\n=======\n>>>>>>> theirs\n}\n"],
  ["merge, with CRLF line ends", "{\r\n<<<<<<< HEAD\r\n=======\r\n>>>>>>> theirs\r\n}\r\n"],
  ["a start marker that was missed", "{\n<<<<<<< HEAD\n}\n"],
  ["a base marker that was missed", "{\n||||||| 1a2b3c4\n}\n"],
  ["a separator that was missed", "{\r\n=======\r\n}\r\n"],
  ["an end marker that was missed", "{\n>>>>>>> theirs\n}\n"],
])("parse errors: conflict markers from Git, %s", (_, text) => {
  const error = parseFailure(text);

  expect(error).toBeInstanceOf(LockfileConflictError);
  expect((error as Error).message).toBe("niksi-lock.json: has merge conflict markers from Git");
});

test("marker characters inside a string are not a merge conflict", () => {
  const text = `{
  "lockfileVersion": 2,
  "skills": {
    "<<<<<<< HEAD": {
      "source": "local:/src/=======",
      "path": ">>>>>>> theirs",
      "integrity": "${integrity}",
      "track": "auto"
    }
  }
}`;
  expect(Object.keys(parseLock(text, "f").skills)).toEqual(["<<<<<<< HEAD"]);

  const broken = parseFailure(text.slice(0, -1));
  expect(broken).toBeInstanceOf(LockfileError);
  expect(broken).not.toBeInstanceOf(LockfileConflictError);
});

const lockWith = (fields: Record<string, string>): string =>
  JSON.stringify({
    lockfileVersion: 2,
    skills: { a: { source: entry.source, path: "", integrity, track: "auto", ...fields } },
  });

test("parse errors: a commit git could read as an option or a ref name", () => {
  for (const commit of [
    "--output=/tmp/probe/PWNED",
    "main",
    "A".repeat(40),
    "a".repeat(39),
    "a".repeat(41),
    "a".repeat(63),
    "",
  ]) {
    expect(() => parseLock(lockWith({ commit }), "niksi-lock.json")).toThrow(
      "niksi-lock.json: a: commit must be a 40- or 64-character lowercase hex hash",
    );
  }
  for (const commit of ["0".repeat(40), "f".repeat(64)]) {
    expect(parseLock(lockWith({ commit }), "f").skills["a"]!.commit).toBe(commit);
  }
});

test("parse errors: a source git could read as an option or a non-Git address", () => {
  for (const source of [
    "--upload-pack=touch /tmp/probe/PWNED",
    "-oProxyCommand=touch /tmp/probe/PWNED",
    "-@github.com:o/r",
    "git@-oProxyCommand=x:o/r",
    "git@[-oProxyCommand=x]:o/r",
    "ext::sh -c touch% /tmp/probe/PWNED",
    "example://repo",
    "http://github.com/o/r",
    "/tmp/repo",
    "o/r",
    "local:",
    "",
  ]) {
    expect(() => parseLock(lockWith({ source }), "niksi-lock.json")).toThrow(
      "niksi-lock.json: a: source must be local:<path>, an https, ssh, or file URL, or user@host:path",
    );
  }
  for (const source of [
    "https://github.com/o/r",
    "ssh://git@github.com/o/r.git",
    "file:///tmp/my repo",
    "git@github.com:o/r",
    "github.com:o/r",
    "git@[::1]:o/r",
    "deploy+ci@hö.st:o/r",
    "local:./skills/mine",
    "local:/tmp/skills",
  ]) {
    expect(parseLock(lockWith({ source }), "f").skills["a"]!.source).toBe(source);
  }
});

test("projectRoot walks up to the nearest marker", async () => {
  const root = join(tmp, "repo");
  const deep = join(root, "src", "components");
  await mkdir(join(root, ".git"), { recursive: true });
  await mkdir(deep, { recursive: true });
  await inDir(deep, () => {
    expect(projectRoot()).toBe(root);
    expect(lockPath("project")).toBe(join(root, "niksi-lock.json"));
  });

  const lockRoot = join(tmp, "lockroot");
  await mkdir(join(lockRoot, "nested"), { recursive: true });
  await writeFile(join(lockRoot, "niksi-lock.json"), serializeLock(emptyLock()));
  await inDir(join(lockRoot, "nested"), () => {
    expect(projectRoot()).toBe(lockRoot);
  });
});

test("projectRoot treats every skills directory root as a marker, not detection-only dirs", async () => {
  for (const marker of [".kiro", ".cline", ".qwen"]) {
    const root = join(tmp, `marker-${marker}`);
    const nested = join(root, "nested");
    await mkdir(join(root, marker), { recursive: true });
    await mkdir(nested, { recursive: true });
    await inDir(nested, () => {
      expect(projectRoot()).toBe(root);
    });
  }
  const cursorRoot = join(tmp, "marker-cursor");
  const cursorNested = join(cursorRoot, "nested");
  await mkdir(join(cursorRoot, ".cursor"), { recursive: true });
  await mkdir(cursorNested, { recursive: true });
  await inDir(cursorNested, () => {
    expect(projectRoot()).toBe(cursorNested);
  });
});

test("an entry with a kiro agent copy round-trips", async () => {
  const copy = { ...entry, copy: true as const, agents: ["kiro" as const] };
  await writeGlobal({ lockfileVersion: 2, skills: { tdd: { ...copy, agents: [...copy.agents] } } });
  expect((await readLock("global")).skills["tdd"]).toEqual(copy);
});

test("projectRoot falls back to cwd when nothing is found", async () => {
  const bare = join(tmp, "bare", "dir");
  await mkdir(bare, { recursive: true });
  await inDir(bare, () => {
    expect(projectRoot()).toBe(bare);
  });
});

test("parse errors: unsafe skill names and inconsistent copy configuration", () => {
  const lock = (name: string, extra = ""): string =>
    `{"lockfileVersion":1,"skills":{${JSON.stringify(name)}:{"source":"https://github.com/o/r","path":"","integrity":"${integrity}","track":"auto"${extra}}}}`;
  expect(() => parseLock(lock(""), "f")).toThrow('f: "": invalid skill name');
  expect(() => parseLock(lock("."), "f")).toThrow('f: ".": invalid skill name');
  expect(() => parseLock(lock(".."), "f")).toThrow('f: "..": invalid skill name');
  expect(() => parseLock(lock("a/b"), "f")).toThrow('f: "a/b": invalid skill name');
  expect(() => parseLock(lock("a\\b"), "f")).toThrow('f: "a\\\\b": invalid skill name');
  expect(() => parseLock(lock("../x"), "f")).toThrow('f: "../x": invalid skill name');
  expect(() => parseLock(lock("a", ',"copy":true,"agents":[]'), "f")).toThrow(
    "f: a: agents must name at least one agent",
  );
  expect(() => parseLock(lock("a", ',"copy":true'), "f")).toThrow(
    "f: a: Set exactly one of agents or copyPath when copy is true",
  );
  expect(() => parseLock(lock("a", ',"agents":["claude"]'), "f")).toThrow(
    "f: a: Set copy to true when an entry contains agents or copyPath",
  );
  expect(parseLock(lock("My_Skill.v2", ',"copy":true,"agents":["claude"]'), "f").skills).toEqual({
    "My_Skill.v2": {
      source: "https://github.com/o/r",
      path: "",
      integrity,
      track: "auto",
      copy: true,
      agents: ["claude"],
    },
  });
});

test("parseLock requires one normalized project-relative destination for a path copy", () => {
  expect(() => parseLock(lockWithEntryA(',"copy":true,"copyPath":"../market"'), "f")).toThrow(
    "Use a normalized project-relative destination root for copyPath",
  );
  expect(() =>
    parseLock(lockWithEntryA(',"copy":true,"copyPath":"skills/../market"'), "f"),
  ).toThrow("Use a normalized project-relative destination root for copyPath");
  expect(() => parseLock(lockWithEntryA(',"copy":true,"copyPath":"/tmp/market"'), "f")).toThrow(
    "Use a normalized project-relative destination root for copyPath",
  );
  expect(() => parseLock(lockWithEntryA(',"copy":true,"copyPath":"C:/market"'), "f")).toThrow(
    "Use a normalized project-relative destination root for copyPath",
  );
  expect(() =>
    parseLock(lockWithEntryA(',"copy":true,"copyPath":"skills\\\\market"'), "f"),
  ).toThrow("Use a normalized project-relative destination root for copyPath");
  expect(() =>
    parseLock(lockWithEntryA(',"copy":true,"agents":["claude"],"copyPath":"market"'), "f"),
  ).toThrow("Set exactly one of agents or copyPath when copy is true");
  expect(() => parseLock(lockWithEntryA(',"copyPath":"market"'), "f")).toThrow(
    "Set copy to true when an entry contains agents or copyPath",
  );
  expect(parseLock(lockWithEntryA(',"copy":true,"copyPath":"."'), "f").skills["a"]!.copyPath).toBe(
    ".",
  );
});

test("placementOf reads exactly one placement from an entry", () => {
  expect(placementOf(entry)).toEqual({ kind: "link", agents: [] });
  expect(placementOf({ ...entry, agents: ["claude", "universal"] })).toEqual({
    kind: "link",
    agents: ["claude", "universal"],
  });
  expect(placementOf({ ...entry, copy: true, agents: ["claude"] })).toEqual({
    kind: "agent-copy",
    agents: ["claude"],
  });
  expect(placementOf({ ...entry, copy: true, copyPath: "custom-directory" })).toEqual({
    kind: "path-copy",
    copyPath: "custom-directory",
  });
});

test("a lockfile carrying installedAt loads without it and re-serializes without it", () => {
  const text = `{"lockfileVersion":1,"skills":{"tdd":{"source":"https://github.com/o/r","path":"","integrity":"${integrity}","track":"auto","installedAt":"2026-08-03T12:00:00Z"}}}`;
  const parsed = parseLock(text, "niksi-lock.json");
  expect(parsed.skills["tdd"]).toEqual({
    source: "https://github.com/o/r",
    path: "",
    integrity,
    track: "auto",
  });
  expect(serializeLock(parsed)).not.toContain("installedAt");
});

test("readLock rejects path copies in global scope and symlink escapes in project scope", async () => {
  const pathEntry = { ...entry, copy: true as const, copyPath: "published" };
  await writeGlobal({ lockfileVersion: 2, skills: { demo: pathEntry } });
  await expect(readLock("global")).rejects.toThrow("path copies require project scope");

  const root = join(tmp, "unsafe-lock-project");
  const outside = join(tmp, "unsafe-lock-outside");
  await mkdir(join(root, ".git"), { recursive: true });
  await mkdir(outside, { recursive: true });
  await symlink(outside, join(root, "published"));
  await inDir(root, async () => {
    await writeFile(
      join(root, "niksi-lock.json"),
      serializeLock({
        lockfileVersion: 2,
        skills: { demo: pathEntry },
      }),
    );
    await expect(readLock("project")).rejects.toThrow("resolves outside the project root");
  });
});

test("a disabled entry round-trips and serializes disabled last", async () => {
  const lock: Lockfile = {
    lockfileVersion: 2,
    skills: {
      linked: { ...entry, disabled: true },
      copied: { ...entry, copy: true, copyPath: "custom-directory", disabled: true },
    },
  };
  expect(parseLock(serializeLock(lock), "niksi-lock.json")).toEqual(lock);
  const raw = JSON.parse(serializeLock(lock)).skills;
  expect(Object.keys(raw.linked)).toEqual([
    "source",
    "branch",
    "path",
    "commit",
    "integrity",
    "track",
    "disabled",
  ]);
  expect(Object.keys(raw.copied)).toEqual([
    "source",
    "branch",
    "path",
    "commit",
    "integrity",
    "track",
    "copy",
    "copyPath",
    "disabled",
  ]);
  await writeGlobal({ lockfileVersion: 2, skills: { tdd: entry } });
  expect(await readFile(lockPath("global"), "utf8")).not.toContain("disabled");
});

test("disabled accepts only true, and a lockfile without it parses unchanged", () => {
  expect(() => parseLock(lockWithEntryA(',"disabled":false'), "f")).toThrow("f: a: ");
  expect(() => parseLock(lockWithEntryA(',"disabled":"yes"'), "f")).toThrow("f: a: ");
  expect(parseLock(lockWithEntryA(""), "f").skills["a"]).toEqual({
    source: "https://github.com/o/r",
    path: "",
    integrity,
    track: "auto",
  });
  expect(parseLock(lockWithEntryA(',"disabled":true'), "f").skills["a"]!.disabled).toBe(true);
});

test("splitDisabled separates enabled from disabled entries", () => {
  const lock: Lockfile = {
    lockfileVersion: 2,
    skills: { alpha: entry, beta: { ...entry, disabled: true } },
  };
  const { enabled, disabled } = splitDisabled(lock);
  expect(Object.keys(enabled.skills)).toEqual(["alpha"]);
  expect(Object.keys(disabled.skills)).toEqual(["beta"]);
  expect(splitDisabled(emptyLock())).toEqual({ enabled: emptyLock(), disabled: emptyLock() });
});

test("a discovery root round-trips after path, and an entry without one has no root key", async () => {
  const lock: Lockfile = {
    lockfileVersion: 2,
    skills: { tdd: { ...entry, path: "plugins/x/skills/tdd", root: "plugins/x" } },
  };
  expect(parseLock(serializeLock(lock), "niksi-lock.json")).toEqual(lock);
  expect(Object.keys(JSON.parse(serializeLock(lock)).skills.tdd)).toEqual([
    "source",
    "branch",
    "path",
    "root",
    "commit",
    "integrity",
    "track",
  ]);
  await writeGlobal({ lockfileVersion: 2, skills: { tdd: entry } });
  expect(await readFile(lockPath("global"), "utf8")).not.toContain("root");
});

test("parse errors: a root that is not a normalized directory inside the source", () => {
  for (const root of [
    "",
    ".",
    "..",
    "../x",
    "plugins/../x",
    "plugins//x",
    "plugins/",
    "/plugins",
    "C:/plugins",
    "plugins\\..\\other",
  ]) {
    expect(() => parseLock(lockWithEntryA(`,"root":${JSON.stringify(root)}`), "f")).toThrow(
      "f: a: root must be a normalized directory inside the source",
    );
  }
  expect(parseLock(lockWithEntryA(',"root":"plugins/x"'), "f").skills["a"]!.root).toBe("plugins/x");
});

const v2Entry = (extra: string): string =>
  `{"lockfileVersion":2,"skills":{"a":{"source":"https://github.com/o/r","path":"","integrity":"${integrity}","track":"auto"${extra}}}}`;

test("a version 1 lockfile reads as version 2 and is written as version 2", () => {
  const parsed = parseLock(lockWithEntryA(',"copy":true,"agents":["claude"]'), "f");
  expect(parsed).toEqual({
    lockfileVersion: 2,
    skills: {
      a: {
        source: "https://github.com/o/r",
        path: "",
        integrity,
        track: "auto",
        copy: true,
        agents: ["claude"],
      },
    },
  });
  expect(serializeLock(parsed).startsWith('{\n  "lockfileVersion": 2,')).toBe(true);
  expect(emptyLock().lockfileVersion).toBe(2);
});

test("a version 2 link entry records its agents without copy", () => {
  const parsed = parseLock(v2Entry(',"agents":["universal","claude"]'), "f");
  expect(parsed.skills["a"]!.agents).toEqual(["universal", "claude"]);
  expect(placementOf(parsed.skills["a"]!)).toEqual({
    kind: "link",
    agents: ["universal", "claude"],
  });
  expect(() => parseLock(v2Entry(',"agents":[]'), "f")).toThrow(
    "f: a: agents must name at least one agent",
  );
  expect(() => parseLock(v2Entry(',"copyPath":"market"'), "f")).toThrow(
    "f: a: Set copy to true when an entry contains copyPath",
  );
  expect(() => parseLock(v2Entry(',"copy":true'), "f")).toThrow(
    "f: a: Set exactly one of agents or copyPath when copy is true",
  );
});

test("a review round-trips between copyPath and disabled, with its keys in order", () => {
  const review = {
    acceptedRules: ["curl-pipe-shell", "reverse-shell"],
    external: { tool: "cisco-ai-skill-scanner", version: "2.2.0", result: "warn", findings: 2 },
  };
  const lock: Lockfile = {
    lockfileVersion: 2,
    skills: {
      tdd: { ...entry, copy: true, copyPath: "custom-directory", review, disabled: true },
    },
  };
  const text = serializeLock(lock);
  expect(parseLock(text, "niksi-lock.json")).toEqual(lock);
  const raw = JSON.parse(text).skills.tdd;
  expect(Object.keys(raw)).toEqual([
    "source",
    "branch",
    "path",
    "commit",
    "integrity",
    "track",
    "copy",
    "copyPath",
    "review",
    "disabled",
  ]);
  expect(Object.keys(raw.review)).toEqual(["acceptedRules", "external"]);
  expect(Object.keys(raw.review.external)).toEqual(["tool", "version", "result", "findings"]);
  expect(
    parseLock(v2Entry(',"review":{"acceptedRules":["curl-pipe-shell"]}'), "f").skills["a"]!.review,
  ).toEqual({ acceptedRules: ["curl-pipe-shell"] });
  expect(serializeLock({ lockfileVersion: 2, skills: { tdd: entry } })).not.toContain("review");
});

const review = (value: string): string => v2Entry(`,"review":${value}`);

test("parse errors: a review without content, rule ids, or a complete external verdict", () => {
  expect(() => parseLock(review("{}"), "f")).toThrow(
    "f: a: review must contain acceptedRules or external",
  );
  expect(() => parseLock(review('{"acceptedRules":[]}'), "f")).toThrow(
    "f: a: acceptedRules must name at least one rule",
  );
  expect(() => parseLock(review('{"acceptedRules":["Curl Pipe"]}'), "f")).toThrow(
    "f: a: acceptedRules must hold rule ids such as curl-pipe-shell",
  );
  expect(() => parseLock(review('{"external":{"tool":"x","version":"1"}}'), "f")).toThrow("f: a: ");
  expect(() =>
    parseLock(review('{"external":{"tool":"x","version":"1","result":"warn","findings":-1}}'), "f"),
  ).toThrow("f: a: ");
});

test("a version 1 lockfile keeps its own rules: agents need copy, and review is not read", () => {
  expect(() => parseLock(lockWithEntryA(',"agents":["claude"]'), "f")).toThrow(
    "f: a: Set copy to true when an entry contains agents or copyPath",
  );
  const parsed = parseLock(lockWithEntryA(',"review":{"acceptedRules":["curl-pipe-shell"]}'), "f");
  expect(parsed.skills["a"]!.review).toBeUndefined();
});

test("recordLinkAgents fills in only a link entry that records no agents", () => {
  const link: LockEntry = { ...entry };
  recordLinkAgents(link, []);
  expect(link.agents).toBeUndefined();
  recordLinkAgents(link, ["claude"]);
  expect(link.agents).toEqual(["claude"]);
  recordLinkAgents(link, ["universal"]);
  expect(link.agents).toEqual(["claude"]);
  const unordered: LockEntry = { ...entry };
  recordLinkAgents(unordered, ["opencode", "claude"]);
  expect(unordered.agents).toEqual(["claude", "opencode"]);
  const copy = { ...entry, copy: true as const, copyPath: "skills" };
  recordLinkAgents(copy, ["claude"]);
  expect(copy).toEqual({ ...entry, copy: true, copyPath: "skills" });
});

const specExample = (spec: string): string => {
  const example = /^## Complete example\n[\s\S]*?^```json\n([\s\S]*?)^```$/mu.exec(spec)?.[1];
  if (example === undefined) throw new Error("docs/lockfile.md has no complete example");
  return example;
};

const specFields = (spec: string): Set<string> => {
  const fields = new Set<string>();
  for (const table of spec.split(/^\| field \| type \| required \| meaning \|$/mu).slice(1)) {
    for (const row of table.split("\n\n")[0]!.split("\n")) {
      const field = /^\| `([A-Za-z]+)` \|/u.exec(row)?.[1];
      if (field !== undefined) fields.add(field);
    }
  }
  return fields;
};

const keysOf = (value: unknown, out = new Set<string>()): Set<string> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return out;
  for (const [key, child] of Object.entries(value)) {
    out.add(key);
    keysOf(child, out);
  }
  return out;
};

test("the complete example in docs/lockfile.md loads as a project lockfile and writes back byte for byte", async () => {
  const example = specExample(await readDoc("lockfile.md"));
  const root = join(tmp, "spec-example");
  await mkdir(join(root, ".git"), { recursive: true });
  await writeFile(join(root, "niksi-lock.json"), example);
  const lock = await inDir(root, () => readLock("project"));
  expect(serializeLock(lock)).toBe(example);
});

test("the complete example in docs/lockfile.md uses every field its tables define", async () => {
  const spec = await readDoc("lockfile.md");
  const lock = JSON.parse(specExample(spec)) as { skills: Record<string, unknown> };
  const used = new Set(Object.keys(lock));
  for (const skill of Object.values(lock.skills)) keysOf(skill, used);
  expect(specFields(spec)).toEqual(used);
});

test("a lockfile error keeps the file and the entry apart from the problem", () => {
  const error = (() => {
    try {
      parseLock('{"lockfileVersion":2,"skills":{"a":{"track":"nope"}}}', "/abs/niksi-lock.json");
    } catch (e) {
      return e;
    }
  })();

  expect(error).toBeInstanceOf(LockfileError);
  expect(error).toMatchObject({
    file: "/abs/niksi-lock.json",
    entry: "a",
    problem: 'unknown track "nope", expected auto or pin',
  });
});
