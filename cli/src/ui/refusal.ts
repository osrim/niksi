import {
  sameNameRefusal,
  type ListedSkill,
  type Listing,
  type Refusal,
  type Selected,
} from "../core/source/listing.ts";
import { fail } from "./prompt.ts";
import { friendlySource } from "./status.ts";
import { escapeLine, skillName } from "./style.ts";

const describeRefusal = (refusal: Refusal, source: string): string => {
  switch (refusal.kind) {
    case "alone":
      return (
        `${refusal.paths.map(escapeLine).join(", ")} must be added on its own, ` +
        "as the only skill in `nik add`."
      );
    case "shared":
      return [
        `${refusal.names.map(escapeLine).join(", ")} has more than one match. Pass a path:`,
        ...refusal.selectors.map((selector) => `  ${escapeLine(selector)}`),
      ].join("\n");
    case "unknown": {
      const { typed, guesses, selectors } = refusal;
      const known =
        guesses.length > 0
          ? `Did you mean ${guesses.map(skillName).join(", ")}?`
          : `Skills: ${selectors.map(skillName).join(", ")}`;
      return `${friendlySource(source)} has no skill${typed.length === 1 ? "" : "s"} called ${typed.map(escapeLine).join(", ")}.\n${known}`;
    }
    case "same-name":
      return `Cannot install two skills named ${escapeLine(refusal.name)}: ${refusal.paths.map(escapeLine).join(" and ")}.\nPick one.`;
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
