import { plural } from "../core/plural.ts";
import { skillWord } from "../core/shell-word.ts";
import { holdsControl, safe, skillName, type SafeText } from "./style.ts";

// A control character prints escaped, and the escaped text can be the name of another skill. So a
// selector that holds one is never shown as a word to paste.
export const isTypable = (selector: string): boolean => !holdsControl(selector);

export const shownWord = (selector: string): SafeText => skillName(skillWord(selector));

// The heading, then one line for each selector that can't be typed. Nothing when all of them can.
export const untypableLines = (selectors: string[]): SafeText[] => {
  const untypable = selectors.filter((selector) => !isTypable(selector));
  if (untypable.length === 0) return [];
  const has =
    untypable.length === 1
      ? "its path has a control character"
      : "their paths have control characters";
  return [
    safe`${plural(untypable.length, "skill")} can't be added by name, because ${has}:`,
    ...untypable.map((selector) => safe`  ${selector}`),
  ];
};
