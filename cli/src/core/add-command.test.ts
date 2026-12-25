import { expect, test } from "bun:test";
import { addFlags, type AddDestination } from "./add-command.ts";

test.each<[AddDestination, string]>([
  [{ scope: "project" }, "-p"],
  [{ scope: "global", agents: ["claude", "universal"] }, "--agent claude,universal -g"],
  [{ scope: "project", copy: true, agents: ["claude"] }, "--copy --agent claude -p"],
  [{ scope: "project", copy: true, copyPath: "my skills" }, "--copy --path 'my skills' -p"],
])("the flags of `nik add` name the whole destination: %o", (destination, flags) => {
  expect(addFlags(destination)).toBe(flags);
});
