import { expect, test } from "bun:test";
import { commandFirst } from "./command-word.ts";

const takesValue = (flag: string): boolean => flag === "--agent";
const order = (line: string): string => commandFirst(line.split(" "), takesValue).join(" ");

test("the first word that is not a flag moves to the front", () => {
  expect(order("-p remove help -y")).toBe("remove -p help -y");
  expect(order("--verbose -p update uninstall")).toBe("update --verbose -p uninstall");
  expect(order("remove -p help")).toBe("remove -p help");
});

test("the value of a flag is not the command", () => {
  expect(order("--agent claude add x")).toBe("add --agent claude x");
  expect(order("--agent=claude add x")).toBe("add --agent=claude x");
  expect(order("--agent -y add x")).toBe("add --agent -y x");
});

test("words without a command keep their order", () => {
  expect(order("-g --agent claude")).toBe("-g --agent claude");
  expect(order("-g -- remove")).toBe("-g -- remove");
  expect(commandFirst([], takesValue)).toEqual([]);
});
