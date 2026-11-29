/**
 * Which share cards the site has and what each says (D3): `site`, and one card per page keyed by the
 * page's route id with `/` kept (`commands/branch`). The landing (`index`) is the site card and the 404
 * has none, so neither gets a page card. Pure, so the `/og/` route and the tests both read it.
 */
import type { OgCard } from "./og-art";

/** The line under "worktree" on the site card: the landing's heading. */
export const SITE_CARD_LINE = "A git worktree for every branch.";

/** A docs page as the cards read it: its collection id and its frontmatter. */
export interface OgDocEntry {
  id: string;
  data: { title: string };
}

/** Pages that share the site card instead of having one: the landing, and the 404 (not a shared page). */
const WITHOUT_OWN_CARD = new Set(["index", "404"]);

export function ogCards(
  entries: readonly OgDocEntry[],
): Record<string, OgCard> {
  const cards: Record<string, OgCard> = {
    site: { kind: "site", line: SITE_CARD_LINE },
  };
  for (const entry of entries) {
    if (WITHOUT_OWN_CARD.has(entry.id)) continue;
    cards[entry.id] = { kind: "page", title: entry.data.title };
  }
  return cards;
}

/**
 * The alt text of a card (`og:image:alt`, `twitter:image:alt`): what the image shows. The site card
 * quotes its line; a page card quotes its title inside a description, so it is never the title alone.
 */
export function ogImageAlt(card: OgCard): string {
  const scene =
    "in light text on a dark panel over a branching graph of green leaves";
  return card.kind === "site"
    ? `Share card for worktree: "${card.line}" ${scene}.`
    : `Share card for the page "${card.title}" ${scene}.`;
}
