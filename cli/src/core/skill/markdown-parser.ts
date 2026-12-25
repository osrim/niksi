import MarkdownIt, { type MarkdownItOptions } from "markdown-it";

// markdown-it caps how much URL text its reference links add up to, and leaves the links past the
// cap as text. The cap keeps rendered pages small. Nothing is rendered here, so every link is read.
export const markdownParser = (options: MarkdownItOptions = {}) => {
  const parser = new MarkdownIt(options);
  parser.core.ruler.at("inline", ({ tokens, md, env }) => {
    for (const { type, content, children } of tokens) {
      if (type === "inline") md.inline.parse(content, md, env, children!);
    }
  });
  return parser;
};
