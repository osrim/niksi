import { expect, test } from "bun:test";
import { nearest, suggestCommands } from "./suggest.ts";

const COMMANDS = ["add", "install", "update", "remove", "list", "i", "up", "rm", "ls"];

test("one wrong, missing or extra letter is a hit", () => {
  expect(nearest("instal", COMMANDS)).toBe("install");
  expect(nearest("updte", COMMANDS)).toBe("update");
  expect(nearest("adds", COMMANDS)).toBe("add");
  expect(nearest("lists", COMMANDS)).toBe("list");
});

test("two swapped letters are a hit", () => {
  expect(nearest("remvoe", COMMANDS)).toBe("remove");
  expect(nearest("isntall", COMMANDS)).toBe("install");
  expect(nearest("udpate", COMMANDS)).toBe("update");
});

test("an alias is suggestible", () => {
  expect(nearest("lst", COMMANDS)).toBe("list");
  expect(nearest("ip", COMMANDS)).toBe("up");
});

test("a short alias is not a catch-all", () => {
  expect(nearest("x", COMMANDS)).toBeUndefined();
  expect(nearest("is", COMMANDS)).toBe("ls");
  expect(nearest("j", ["i"])).toBeUndefined();
});

test("nothing close enough suggests nothing", () => {
  expect(nearest("frobnicate", COMMANDS)).toBeUndefined();
  expect(nearest("publish", COMMANDS)).toBeUndefined();
  expect(nearest("", COMMANDS)).toBeUndefined();
});

test("the closest wins, and a tie goes to the earlier candidate", () => {
  expect(nearest("lis", ["list", "ls"])).toBe("list");
  expect(nearest("l", ["ls", "list"])).toBe("ls");
});

const NAMES = ["add", "install", "update", "remove", "list", "disable", "enable", "uninstall"];

const LETTERS = "unistalx";

const oneEditAway = (word: string): string[] => {
  const typos = new Set<string>();
  for (let at = 0; at <= word.length; at++) {
    const [before, after] = [word.slice(0, at), word.slice(at)];
    for (const letter of LETTERS) typos.add(before + letter + after);
    if (after === "") continue;
    typos.add(before + after.slice(1));
    for (const letter of LETTERS) typos.add(before + letter + after.slice(1));
    if (after.length > 1) typos.add(before + after[1] + after[0] + after.slice(2));
  }
  return [...typos];
};

test("no typo of uninstall with one or two edits suggests install alone", () => {
  const near = oneEditAway("uninstall");
  const typos = new Set(near.concat(near.flatMap(oneEditAway)));
  typos.delete("install");

  expect(typos.size).toBeGreaterThan(10_000);
  expect([...typos].filter((typo) => suggestCommands(typo, NAMES).join(" ") === "install")).toEqual(
    [],
  );
});

test("a typo as near to uninstall as to install suggests uninstall", () => {
  for (const typo of ["uninstal", "uinstall", "nuinstall", "ninstall"])
    expect(suggestCommands(typo, NAMES)).toEqual(["uninstall"]);
});

test("a typo that could be either of two opposites suggests both", () => {
  expect(suggestCommands("unstall", NAMES)).toEqual(["install", "uninstall"]);
  expect(suggestCommands("iunstall", NAMES)).toEqual(["install", "uninstall"]);
  expect(suggestCommands("dnable", NAMES)).toEqual(["enable", "disable"]);
});

test("a clear typo suggests one command, and a far one suggests none", () => {
  for (const typo of ["isntall", "instal", "intall", "installl"])
    expect(suggestCommands(typo, NAMES)).toEqual(["install"]);
  expect(suggestCommands("nable", NAMES)).toEqual(["enable"]);
  expect(suggestCommands("disabel", NAMES)).toEqual(["disable"]);
  expect(suggestCommands("frobnicate", NAMES)).toEqual([]);
});
