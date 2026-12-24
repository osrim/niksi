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

export default defineConfig({
  categories: {
    correctness: "error",
    suspicious: "error",
  },
  rules: {
    "func-style": ["error", "expression"],
    "eslint/no-restricted-imports": ["error", { paths: [printsRaw], patterns: [escapesByHand] }],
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
        "**/*.test.ts",
      ],
      rules: { "eslint/no-restricted-imports": "off" },
    },
  ],
});
