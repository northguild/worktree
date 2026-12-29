/**
 * Markdown plugin: sets a heading's id from an MDX comment that reads `heading-id: <id>`, on its own line directly above the
 * heading (blank lines allowed), and removes the comment. The id then feeds the heading's anchor link and Starlight's
 * contents list, so the address stays put while the heading's words are free to say something else.
 *
 * Ported from northguild/gmt, apps/dox/src/lib/rehype-heading-id.ts (DOX-G25). That one is a unified rehype plugin; this
 * site's Astro 7 runs the Sätteri Markdown processor, which has no rehype, so the same rule is a Sätteri hast plugin.
 * `readHeadingIds` is left out: this site's chat corpus links a page's route and never a fragment
 * (worker/build-context.mjs). Used by about.mdx (#398), whose "Sponsor us" heading keeps the id `support-us`: ad blockers
 * hide an element named `sponsor-*`.
 */

/** The text of the comment, without its `{` `}`. */
const COMMENT = /^\/\*\s*heading-id:(.*?)\*\/$/;
const VALID_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEADING = /^h[1-6]$/;

/** The minimal shape of a hast node this plugin reads. */
export interface HeadingIdNode {
  type: string;
  tagName?: string;
  value?: string;
  children?: HeadingIdNode[];
}

/** The id a comment sets, or null when the text is not a heading-id comment. Throws on an id that is not lower-case words. */
export function commentId(value: string, file: string): string | null {
  const match = COMMENT.exec(value.trim());
  if (match === null) return null;
  const id = match[1].trim();
  if (!VALID_ID.test(id))
    throw new Error(
      `${file}: heading-id "${id}" is not lower-case words joined by hyphens`,
    );
  return id;
}

const isBlank = (node: HeadingIdNode): boolean =>
  node.type === "text" && (node.value ?? "").trim() === "";

/** The heading directly below `index` among `siblings`, blank text between allowed, or throws. */
export function headingAfter(
  siblings: HeadingIdNode[],
  index: number,
  id: string,
  file: string,
): HeadingIdNode {
  const next = siblings.slice(index + 1).find((node) => !isBlank(node));
  if (next?.type !== "element" || !HEADING.test(next.tagName ?? ""))
    throw new Error(
      `${file}: heading-id "${id}" has no heading directly below it`,
    );
  return next;
}

/** The part of Sätteri's hast visitor context this plugin uses. Sätteri's own types are not a dependency of this site. */
interface VisitorContext {
  readonly fileURL: URL | undefined;
  parent(node: unknown): unknown;
  indexOf(node: unknown): number | undefined;
  setProperty(node: unknown, key: string, value: unknown): void;
  removeNode(node: unknown): void;
}

export const headingIdPlugin = {
  name: "heading-id",
  mdxFlowExpression(node: { value?: string }, ctx: VisitorContext): void {
    const file = ctx.fileURL?.pathname ?? "page";
    const id = commentId(node.value ?? "", file);
    if (id === null) return;
    const parent = ctx.parent(node) as HeadingIdNode;
    const index = ctx.indexOf(node) ?? -1;
    const heading = headingAfter(parent.children ?? [], index, id, file);
    ctx.setProperty(heading, "id", id);
    ctx.removeNode(node);
  },
};
