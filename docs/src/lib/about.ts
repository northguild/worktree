/**
 * The About page's facts (#398), as northguild.dev's About page has them (northguild/northguild.dev,
 * apps/site/src/pages/about.astro, data/projects.ts and data/links.ts at commit 897911e8). The page keeps that page's
 * sections, order and wording, with two changes: the project list (northguild.dev first, then GMT), and a shorter star
 * text (WaysToHelp.astro), which keeps the three cards in "Other ways to help" about the same length, as on GMT's.
 */

/** NorthGuild's Discord invite, the header's too (SocialIcons.astro). */
export const DISCORD = "https://discord.gg/TdvQdP3t5a";

export const OPEN_COLLECTIVE = "https://opencollective.com/northguild";

export const OPEN_SOURCE_EUROPE = "https://www.opensourceeurope.org/";

/**
 * The two owners. The display name is the one on their GitHub profile. The location is the profile's when the page was
 * built; the browser swaps in the profile's current one (owner-order.ts).
 */
export const OWNERS = [
  {
    name: "Craig of House Curtis",
    login: "craig-o-curtis",
    location: "Espoo, Finland",
  },
  {
    name: "Baldur Páll Hólmgeirsson",
    login: "baldurpan",
    location: "Ísafjörður, Iceland",
  },
] as const;

/** A NorthGuild project the page links to or asks a star for. */
export interface Project {
  name: string;
  description: string;
  href: string;
  githubHref: string;
}

/** A project in "Our projects": the label of its first button, which opens `href` in this tab (northguild.dev's own). */
export interface OtherProject extends Project {
  hrefLabel: "Visit" | "Docs";
}

/** The projects to star: GMT and worktree, as on northguild.dev. */
export const STAR: Pick<Project, "name" | "githubHref">[] = [
  { name: "GMT", githubHref: "https://github.com/northguild/gmt" },
  { name: "worktree", githubHref: "https://github.com/northguild/worktree" },
];

/**
 * "Our projects": the other NorthGuild sites. GMT's description is its package's own `description`, verbatim;
 * northguild.dev's line is the one this page's intro opens with.
 */
export const OTHER_PROJECTS: OtherProject[] = [
  {
    name: "northguild.dev",
    description: "NorthGuild builds open-source tools for developers.",
    href: "https://northguild.dev/",
    hrefLabel: "Visit",
    githubHref: "https://github.com/northguild/northguild.dev",
  },
  {
    name: "GMT",
    description:
      "Temporal-based date and time utilities with timezone support and polyfill integration.",
    href: "https://northguild.dev/gmt/",
    hrefLabel: "Docs",
    githubHref: "https://github.com/northguild/gmt",
  },
];

/** The repos whose merges decide which owner is listed first. */
export const OWNER_ORDER_REPOS = [
  "northguild/northguild.dev",
  "northguild/gmt",
  "northguild/worktree",
];
