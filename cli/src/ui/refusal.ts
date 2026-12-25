import {
  sameNameRefusal,
  type ListedSkill,
  type Listing,
  type Refusal,
  type Selected,
} from "../core/source/listing.ts";
import { friendlySource } from "../core/source/coordinate.ts";
import { fail } from "./prompt.ts";
import { isTypable, shownWord, untypableLines } from "./skill-word.ts";
import { joinText, safe, type SafeText } from "./style.ts";

const describeRefusal = (refusal: Refusal, source: string): SafeText => {
  switch (refusal.kind) {
    case "alone":
      return safe`${refusal.paths.join(", ")} must be added on its own, as the only skill in \`nik add\`.`;
    case "shared":
      return joinText(
        [
          `${refusal.names.join(", ")} has more than one match. Pass a path:`,
          ...refusal.selectors.filter(isTypable).map((selector) => safe`  ${shownWord(selector)}`),
          ...untypableLines(refusal.selectors),
        ],
        "\n",
      );
    case "unknown": {
      const { typed, guesses, selectors } = refusal;
      const close = guesses.filter(isTypable);
      const known =
        close.length > 0
          ? safe`Did you mean ${joinText(close.map(shownWord))}?`
          : joinText(
              [
                safe`Skills: ${joinText(selectors.filter(isTypable).map(shownWord))}`,
                ...untypableLines(selectors),
              ],
              "\n",
            );
      return safe`${friendlySource(source)} has no skill${typed.length === 1 ? "" : "s"} called ${typed.join(", ")}.\n${known}`;
    }
    case "same-name":
      return safe`Cannot install two skills named ${refusal.name}: ${refusal.paths.join(" and ")}.\nPick one.`;
  }
};

export const selectTyped = (listing: Listing, typed: string[]): Selected => {
  const selection = listing.select(typed);
  if (selection.kind === "selected") return selection;
  return fail(describeRefusal(selection, listing.source.id));
};

export const requireDistinct = (skills: ListedSkill[], source: string): void => {
  const refusal = sameNameRefusal(skills);
  if (refusal !== undefined) fail(describeRefusal(refusal, source));
};
