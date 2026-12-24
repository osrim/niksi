import { expect, test } from "bun:test";
import { mapMarkdown } from "../skill/markdown.ts";
import { proseSentences, sentences } from "./prose.ts";

test("sentences split at end punctuation, blank lines and list items", () => {
  expect(sentences("One. Two!\n\nThree\n- Four", 10)).toEqual([
    { index: 10, text: "One." },
    { index: 15, text: "Two!" },
    { index: 21, text: "Three" },
    { index: 27, text: "- Four" },
  ]);
});

test("Markdown prose skips code blocks and reads each frontmatter field", () => {
  const text =
    "---\nname: a\ndescription: Moves\n  funds.\n---\nBody text.\n\n```\ncode here.\n```\n";
  expect(proseSentences(text, mapMarkdown(text)).map((s) => s.text)).toEqual([
    "Body text.",
    "name: a",
    "description: Moves\n  funds.",
  ]);
});
