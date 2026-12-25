import { expect, test } from "bun:test";
import { toJson } from "./json.ts";

test("control and format characters are escaped, and parse back to the same text", () => {
  const value = { text: 'a\u001b[2J\u007f\u009b\u202e\u2028\u{e0041}\nb"\\é🙂' };

  const text = toJson(value);

  expect(text).toBe(
    '{\n  "text": "a\\u001b[2J\\u007f\\u009b\\u202e\\u2028\\udb40\\udc41\\nb\\"\\\\é🙂"\n}',
  );
  expect(JSON.parse(text)).toEqual(value);
});
