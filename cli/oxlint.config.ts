import { defineConfig } from "oxlint";

const printsRaw = {
  name: "@clack/prompts",
  allowImportNames: ["S_WARN", "unicodeOr"],
  message: "Print through ui/log.ts and ask through ui/prompt.ts, which escape text from outside.",
};

const escapesByHand = {
  regex: "/style\\.ts$",
  importNames: ["escapeControl", "escapeLine", "recolored"],
  message: "Output functions escape plain strings. Use safe`...` or block() from ui/style.ts.",
};

const readsPartOfTheLinks = {
  name: "markdown-it",
  message: "Parse through core/skill/markdown-parser.ts, which reads every link.",
};

export default defineConfig({
  categories: {
    correctness: "error",
    suspicious: "error",
  },
  rules: {
    "func-style": ["error", "expression"],
    "eslint/no-restricted-imports": ["error", { paths: [printsRaw, readsPartOfTheLinks], patterns: [escapesByHand] }],
    "eslint/require-await": "error",
    "eslint/require-unicode-regexp": "error",
    "eslint/no-loop-func": "error",
    "unicorn/prefer-array-find": "error",
    "oxc/no-map-spread": "error",
  },
  overrides: [
    {
      // The modules that write the frame, and the pager session, which escapes for another reader.
      files: [
        "src/ui/log.ts",
        "src/ui/prompt.ts",
        "src/ui/group-picker.ts",
        "src/ui/pager.ts",
        "src/ui/search-picker.ts",
        "**/*.test.ts",
      ],
      rules: { "eslint/no-restricted-imports": ["error", { paths: [readsPartOfTheLinks] }] },
    },
    {
      files: ["src/core/skill/markdown-parser.ts"],
      rules: {
        "eslint/no-restricted-imports": [
          "error",
          { paths: [printsRaw], patterns: [escapesByHand] },
        ],
      },
    },
  ],
});
