/**
 * /worktree/og/<id>.png (D2, D3): one share card per key of `ogCards`, `site` and one per docs page, drawn at
 * build time by `renderCard`. The key keeps its `/`, so `commands/branch` is `og/commands/branch.png`.
 */
import { getCollection } from "astro:content";
import type { APIRoute, GetStaticPaths } from "astro";
import { renderCard } from "../../lib/og-art";
import { ogCards } from "../../lib/og-cards";

export const getStaticPaths = (async () => {
  const cards = ogCards(await getCollection("docs"));
  return Object.entries(cards).map(([key, card]) => ({
    params: { route: `${key}.png` },
    props: { card },
  }));
}) satisfies GetStaticPaths;

export const GET: APIRoute<
  Awaited<ReturnType<typeof getStaticPaths>>[number]["props"]
> = async ({ props }) => {
  const png = await renderCard(props.card);
  return new Response(png as Uint8Array<ArrayBuffer>, {
    headers: { "Content-Type": "image/png" },
  });
};
