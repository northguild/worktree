// @vitest-environment node

import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  auditDist,
  cyanFindings,
  cyanLiterals,
  followDate,
  imageSize,
  namesCyan,
  sourcePathOf,
} from "./audit-dist.mjs";

// The audit is tested against a small compliant site built here, then broken one rule at a time. Expected
// values come from plan §4.8 (what the audit asserts), D3 (URL form: https://northguild.dev/worktree/<path>/)
// and D10 (which JSON-LD types go where) — never from the audit's own constants. The 31 paths are the About page (#398) and the 24 old
// routes at 2633f3a, the two #238 added (5c741ee), the Rex Sessions guide (#270) and the `rename` command page (#272) and the custom issue provider guide (#357) and the `claude-hook` page (#279) under D17 (2026-11-04): /docs becomes the landing at the root, /docs/getting-started becomes
// /getting-started/, every other /docs/<p> becomes /<p>/.
const ORIGIN = "https://northguild.dev/worktree/";
const PATHS = [
  "",
  "about",
  "changelog",
  "commands",
  "commands/branch",
  "commands/checkout",
  "commands/cleanup",
  "commands/config",
  "commands/linear-listen",
  "commands/list",
  "commands/open",
  "commands/remove",
  "commands/rename",
  "commands/claude-hook",
  "configuration",
  "faq",
  "getting-started",
  "guides",
  "guides/clickup-integration",
  "guides/context-switching",
  "guides/custom-issue-provider",
  "guides/editor-integration",
  "guides/env-files",
  "guides/github-issue-integration",
  "guides/herdr-spaces",
  "guides/rex-sessions",
  "guides/jira-integration",
  "guides/linear-agent-delegation",
  "guides/linear-integration",
  "guides/team-conventions",
  "project-configuration",
];
const url = (path) => (path === "" ? ORIGIN : `${ORIGIN}${path}/`);

// The fixture's dates are fixed; sourcePathOf, which the real date oracle reads, is tested against a real directory below.
// No page carries an "Edit page" link (the user, 2026-11-04, replacing phase 8's edit links), so the fixture draws none;
// EDIT_LINK is Starlight's, for the tests that put one back.
const DATE = "2026-11-04";
const FIXTURE = { expectedDate: () => DATE };
const EDIT_LINK =
  '<a href="https://github.com/northguild/worktree/edit/main/docs/src/content/docs/faq.mdx" class="sl-flex">Edit page</a>';
const descriptionOf = (path) => `A description of ${path || "the root"}.`;
const titleOf = (path) => path || "Home";
// D9: the changelog and the About page are under `## Optional`; every other page is under `## Documentation`. `sections` overrides
// that split by path (to put a page in the wrong one).
const llmsTxt = (paths, described = {}, sections = {}) => {
  const item = (p) =>
    `- [${titleOf(p)}](${url(p)}): ${described[p] ?? descriptionOf(p)}`;
  const sectionOf = (p) =>
    sections[p] ??
    (p === "changelog" || p === "about" ? "Optional" : "Documentation");
  return [
    "# @northguild/worktree",
    "",
    "> Docs.",
    "",
    "## Documentation",
    "",
    ...paths.filter((p) => sectionOf(p) === "Documentation").map(item),
    "",
    "## Optional",
    "",
    ...paths.filter((p) => sectionOf(p) === "Optional").map(item),
    "",
  ].join("\n");
};

// D8: every page but the 404 links its llms.txt, as Head.astro renders it.
const LLMS_LINK =
  '<link rel="describedby" type="text/plain" href="https://northguild.dev/worktree/llms.txt"/>';

function jsonLd(path) {
  const types =
    path === ""
      ? ["SoftwareApplication", "WebSite", "Organization"]
      : ["SoftwareApplication", "BreadcrumbList"];
  return JSON.stringify({
    "@context": "https://schema.org",
    "@graph": types.map((type) => ({ "@type": type })),
  });
}

// Phase 9 (accessibility, plan #235 Scope): every icon-only button has an accessible name; a name that stands beside
// visible text contains it (WCAG 2.5.3 Label in Name); the
// package-manager tabs are at least 44px tall (the issue, requirement 8). The markup below is what the built
// pages carry for those controls, read off the build.
const SEARCH_BUTTON =
  '<button data-open-modal aria-label="Search"><svg aria-hidden="true"></svg><span aria-hidden="true">Search</span><kbd><kbd>Ctrl</kbd><kbd>K</kbd></kbd></button>';
const MENU_BUTTON =
  '<button popovertarget="starlight__sidebar"><svg aria-hidden="true"></svg><span class="sr-only">Menu</span></button>';
const COPY_BUTTON =
  '<button title="Copy to clipboard" data-code="x"><div></div></button>';
// #352 (D1, D4): the theme control is the "Dark theme" switch in the settings gear's panel. The gear is the header's one
// button named "Settings", a native `popovertarget` onto a `[popover]`; there is no `starlight-theme-select` and no copy
// in the mobile menu. The theme provider's script is inline in the head (no flash of the wrong theme) with a no-op
// `updatePickers`, which Starlight's page may call. Both are what the build renders.
// #352 phase 5 (D9): below the switch, a mute button named "Mute" (a toggle: `aria-pressed`) and a native range named
// "Volume", 1 to 11, which the build renders.
const SOUND_ROW =
  '<div class="settings-sound"><button type="button" id="settings-sound-mute" class="sound-mute" aria-label="Mute" aria-pressed="false"><svg aria-hidden="true"></svg></button><div class="stem-fader"><input type="range" id="settings-sound-volume" min="1" max="11" step="1" value="5" aria-label="Volume"><svg aria-hidden="true"></svg></div></div>';
// #352 phase 7 (D14): below the sound row, the aura's switch named "Aura" and a radio group named "Aura track" (Forest air,
// Leaves overhead), in every page's markup; CSS hides them wherever `<html>` has no `data-aura`, which an inline script
// on the landing alone sets.
const AURA_ROW =
  '<div class="settings-aura"><label class="settings-row"><span>Aura</span><span class="leaf-switch"><input type="checkbox" role="switch" id="settings-aura"><svg aria-hidden="true"></svg></span></label><div class="aura-track" role="radiogroup" aria-label="Aura track" hidden><label><input type="radio" name="settings-aura-track" value="forest" checked><span>Forest air</span></label><label><input type="radio" name="settings-aura-track" value="overhead"><span>Leaves overhead</span></label></div></div>';
const AURA_MARK =
  '<script>document.documentElement.setAttribute("data-aura","");</script>';
const AURA_CSS =
  "html:not([data-aura]) .settings-aura,.aura-track[hidden]{display:none}";
// #352 phase 13: the inline script after the controls that makes the panel's two starting states true before the module runs
// (SettingsControl.astro; the build keeps its text), and the unlayered rule that hides the right group's other chips below
// 50rem (Header.astro), as the minifier writes it: the gear's wrapper is excluded.
const START_SCRIPT =
  '<script>(function(){var root=document.documentElement;var mute=document.getElementById("settings-sound-mute");var dark=document.getElementById("settings-theme-dark");if(mute)mute.setAttribute("aria-pressed",String(root.dataset.sound!=="on"));if(dark)dark.checked=root.dataset.theme!=="light";})();</script>';
const HIDE_CHIPS_CSS =
  "@media (width<=49.9375rem){.social-icons:where(.astro-abc)>:not([data-settings-control]){display:none}}";
const SETTINGS_BUTTON =
  '<div class="settings-control"><button type="button" id="settings-button" class="header-chip settings-toggle" popovertarget="settings-pop" aria-label="Settings" title="Settings" aria-expanded="false"><svg aria-hidden="true" focusable="false"></svg></button><div id="settings-pop" class="settings-pop" popover role="group" aria-label="Settings"><label><span>Dark theme</span><input type="checkbox" role="switch" id="settings-theme-dark"></label>' +
  SOUND_ROW +
  AURA_ROW +
  "</div></div>" +
  START_SCRIPT;
const THEME_PROVIDER =
  "<script>window.StarlightThemeProvider = (() => { localStorage.getItem('starlight-theme'); document.documentElement.dataset.theme = 'dark'; return { updatePickers() {} }; })();</script>";
const CONTROLS = `${SEARCH_BUTTON}${MENU_BUTTON}${COPY_BUTTON}`;

// Phase 13 (D17, northguild.dev's Header.astro at ade22a5): the header's two NorthGuild links and its two community
// links, as the build renders them. The wording "(opens in a new tab)" is northguild.dev's own.
const NORTHGUILD_LINK =
  '<a href="https://northguild.dev/" class="wordmark"><svg aria-hidden="true"></svg><span>NorthGuild</span></a>';
const PRODUCT_LINK = '<a href="/worktree/" class="product">worktree</a>';
const community = (href, label, extra = "") =>
  `<a ${extra || 'target="_blank" rel="noopener noreferrer"'} href="${href}" aria-label="${label} (opens in a new tab)"><svg aria-hidden="true"></svg></a>`;
const GITHUB_HREF = "https://github.com/northguild/worktree";
const GITHUB_LINK = community(GITHUB_HREF, "worktree on GitHub");
const DISCORD_LINK = community(
  "https://discord.gg/TdvQdP3t5a",
  "NorthGuild on Discord",
);
// #398: the heart is first of the three icon links, to this site's About page, in the same tab: no target, no rel, and its
// name and tooltip are both "About and sponsor". On /about/ it is the current page.
const ABOUT_HREF = "/worktree/about/";
const heartLink = ({
  current = false,
  label = "About and sponsor",
  title = "About and sponsor",
  extra = "",
} = {}) =>
  `<a${extra} class="header-chip" href="${ABOUT_HREF}"${label === null ? "" : ` aria-label="${label}"`}${title === null ? "" : ` title="${title}"`}${current ? ' aria-current="page"' : ""}><svg aria-hidden="true" focusable="false"></svg></a>`;
const HEART_LINK = heartLink();
// #309 phase 4 (D2): the header's "Chat with Dox" crystal link (gmt's Header.astro) is first in the right group, ahead of the
// gear; on /dox it is the current page. The mobile menu carries a copy before the social icons (gmt's
// MobileMenuFooter.astro), on the pages that have a sidebar.
const DOX_HREF = "/worktree/dox/";
const doxLink = (current = false) =>
  `<a href="${DOX_HREF}" class="header-chip dox-link" aria-label="Chat with Dox" title="Chat with Dox"${current ? ' aria-current="page"' : ""}><svg aria-hidden="true" focusable="false"></svg></a>`;
const header = (parts = {}) =>
  `<header class="header"><div class="brand">${parts.northguild ?? NORTHGUILD_LINK}<span aria-hidden="true">/</span>${parts.product ?? PRODUCT_LINK}</div>${parts.dox ?? doxLink()}${parts.heart ?? HEART_LINK}${parts.github ?? GITHUB_LINK}${parts.discord ?? DISCORD_LINK}${parts.settings ?? SETTINGS_BUTTON}</header>`;
const HEADER = header();
const MOBILE_MENU = `<div class="mobile-preferences sl-flex"><div class="social-icons">${doxLink()}${HEART_LINK}${GITHUB_LINK}${DISCORD_LINK}</div></div>`;

// #266 phase 3 (D6-D9): the landing's header carries the entrance marker and, inline before the header paints, the
// script that turns the entrance off for an arrival from another page of the site. Header.astro renders both inside
// the <header>, the script first; no other page's header has either. The entrance keyframes (custom.css) are named
// `header-entrance-*` and live under the no-preference query alone.
const ENTRANCE_SCRIPT =
  '<script>try{var f=new URL(document.referrer);if(f.origin===location.origin&&(f.pathname+"/").indexOf("/worktree/")===0)document.documentElement.setAttribute("data-entrance-off","")}catch(e){}</script>';
const LANDING_HEADER = HEADER.replace(
  '<header class="header">',
  `<header class="header" data-landing-entrance>${ENTRANCE_SCRIPT}`,
);
const GATE = ":root:not([data-entrance-off]) .header[data-landing-entrance]";
// #352 D16: the entrance's built CSS as custom.css writes it. Title, search and Dox fade; the colour pass paints Dox, GitHub,
// heart (#398), GitHub, Discord, gear in that order at `--entrance-ink-start + n * --entrance-ink-step`, starting (1.4s) after the
// Dox fade has ended (0.6s delay + 0.6s duration = 1.2s); the heart, GitHub, Discord and the gear do not fade. `entranceChips` takes each chip's
// animation so a test can break one alone.
const ENTRANCE_VARS = `${GATE}{--entrance-fade-duration:.6s;--entrance-fade-delay-title:.3s;--entrance-fade-delay-search:.45s;--entrance-fade-delay-dox:.6s;--entrance-ink-start:1.4s;--entrance-ink-step:.15s;--entrance-ink-duration:.5s}`;
const ENTRANCE_FADE_DOX =
  "header-entrance-fade var(--entrance-fade-duration) cubic-bezier(.22, 1, .36, 1) var(--entrance-fade-delay-dox) backwards";
const entranceInk = (n) =>
  `header-entrance-ink var(--entrance-ink-duration) ease-out ${n === 0 ? "var(--entrance-ink-start)" : `calc(var(--entrance-ink-start) + ${n === 1 ? "" : `${n} * `}var(--entrance-ink-step))`} backwards`;
const entranceChips = ({
  dox = `${ENTRANCE_FADE_DOX}, ${entranceInk(0)}`,
  heart = entranceInk(1),
  github = entranceInk(2),
  discord = entranceInk(3),
  gear = entranceInk(4),
} = {}) =>
  `${GATE} a.dox-link{animation:${dox}}${GATE} a.header-chip:not(.dox-link){animation:${heart}}${GATE} a.header-chip:not(.dox-link)+a.header-chip{animation:${github}}${GATE} a.header-chip:not(.dox-link)+a.header-chip+a.header-chip{animation:${discord}}${GATE} .settings-toggle{animation:${gear}}`;
const ENTRANCE_CSS = `@media (prefers-reduced-motion:no-preference){@keyframes header-entrance-fade{from{opacity:0;transform:translateY(.75rem)}}@keyframes header-entrance-ink{from{color:var(--gmt-ice-dim)}}${ENTRANCE_VARS}${GATE} .brand>:is(.slash,.product-line){animation:header-entrance-fade .6s backwards}${GATE} site-search>button[data-open-modal]{animation:header-entrance-fade .6s backwards}${entranceChips()}}`;

// Phase 15 (the user, 2026-11-04): the landing is the hero alone, with no footer, so it carries no date; every other
// page keeps one. And no page carries the project line, the footer's licence, version and
// maintainers block (the user, 2026-11-04: "lose this content that is on every damn page ... is there any need for an
// MIT license there? No need for namecalling on every page either").
const PROJECT_FOOTER =
  '<div class="project-footer"><span>MIT 2026 © northguild</span></div>';
const MAINTAINERS =
  '<div><div>Maintainers:</div><ul aria-label="Maintainers"><li><a href="https://github.com/baldurpan">Baldur</a></li></ul></div>';

// Phase 16 (D18, the leaf-particle hero): the landing alone loads the hero loader and carries the art box, whose still
// SVG and canvas are aria-hidden. The loader reaches the effect only through a dynamic import().
const HERO_SCRIPT =
  '<script type="module" src="/worktree/_astro/HeroLeaves.ghighi.js"></script>';
const HERO_ART =
  '<div class="art" data-hero-art><svg class="hero-still" aria-hidden="true" focusable="false"></svg><canvas class="hero-canvas" data-hero-canvas aria-hidden="true"></canvas></div>';

// Plan §9 Q3: the favicon (Starlight's own link, the ICO fallback and the touch icon) and the share preview, as the build
// renders them on every page; the 404 carries the icons too.
const ICONS = [
  '<link rel="shortcut icon" href="/worktree/favicon.svg" type="image/svg+xml"/>',
  '<link rel="icon" href="/worktree/favicon.ico" sizes="32x32"/>',
  '<link rel="apple-touch-icon" href="/worktree/apple-touch-icon.png"/>',
].join("\n");
// #286: the share card is `og/<key>.png` (the page's route id; `site` for the landing, the 404 and /dox/), with `?v=` the
// first 12 hex of its SHA-256. The hash is computed here by node:crypto from the fixture's own bytes, never by the audit.
const sha12 = (bytes) =>
  createHash("sha256").update(bytes).digest("hex").slice(0, 12);
const keyOf = (path) => (path === "" ? "site" : path);
// A card is a valid PNG header plus the key's own bytes, so every card has a hash of its own.
const cardFile = (key) => Buffer.concat([png(1200, 630), Buffer.from(key)]);
const cardUrl = (key, bytes = cardFile(key)) =>
  `${ORIGIN}og/${key}.png?v=${sha12(bytes)}`;
const altOf = (key) => `A card for ${key}.`;
const previewTags = (key) =>
  [
    `<meta property="og:image" content="${cardUrl(key)}"/>`,
    '<meta property="og:image:type" content="image/png"/>',
    '<meta property="og:image:width" content="1200"/>',
    '<meta property="og:image:height" content="630"/>',
    `<meta property="og:image:alt" content="${altOf(key)}"/>`,
    `<meta name="twitter:image" content="${cardUrl(key)}"/>`,
    `<meta name="twitter:image:alt" content="${altOf(key)}"/>`,
    '<meta property="og:locale" content="en_US"/>',
  ].join("\n");

function jpeg(width, height) {
  const app0 = [0xff, 0xe0, 0x00, 0x04, 0x00, 0x00];
  const sof0 = [
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    0x03,
  ];
  return Buffer.from([
    0xff,
    0xd8,
    ...app0,
    0xff,
    ...sof0,
    ...new Array(9).fill(0),
    0xff,
    0xd9,
  ]);
}

// A PNG's signature and IHDR chunk (PNG spec §11.2.2): length 13, "IHDR", then width and height as 32-bit integers.
function png(width, height) {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

/** The landing's "Ask Dox" as Hero.astro renders it: a link to /dox/ carrying the crystal after its label (gmt's `.gmt-dox-cta`). */
const ASK_DOX =
  '<a href="/worktree/dox/" class="ask-dox gmt-dox-cta">Ask Dox' +
  '<svg aria-hidden="true" focusable="false"></svg></a>';

// #398: the About page's contents list links to the "Sponsor us" heading, whose id is `support-us`, not `sponsor-us`.
const ABOUT_BODY =
  '<nav><a href="#support-us"><span>Sponsor us</span></a></nav><div class="sl-heading-wrapper level-h2"><h2 id="support-us">Sponsor us</h2></div>';

function page(path, overrides = {}) {
  const description = overrides.description ?? descriptionOf(path);
  const time = overrides.time ?? `${DATE}T10:00:00.000Z`;
  const canonical = overrides.canonical ?? url(path);
  const heading =
    path === ""
      ? "A git worktree for every branch"
      : path === "getting-started"
        ? "Getting Started with @northguild/worktree"
        : path;
  // D17: the root is a landing whose call to action is "Get started", linking to Getting Started; beside it, the
  // "Ask Dox" link to /dox/ (the user, 2026-11-08; a link since #309 D2).
  const landing =
    path === ""
      ? (overrides.landing ??
        '<a href="/worktree/getting-started/" class="sl-link-button primary">Get started</a>' +
          ASK_DOX)
      : "";
  return [
    "<!doctype html><html><head>",
    overrides.provider ?? THEME_PROVIDER,
    `<title>${titleOf(path)} · @northguild/worktree</title>`,
    `<link rel="canonical" href="${canonical}"/>`,
    `<meta property="og:title" content="${path || "Home"}"/>`,
    `<meta property="og:description" content="${description}"/>`,
    `<meta property="og:url" content="${url(path)}"/>`,
    `<meta property="og:site_name" content="@northguild/worktree"/>`,
    `<meta name="twitter:card" content="summary_large_image"/>`,
    overrides.preview ?? previewTags(keyOf(path)),
    overrides.icons ?? ICONS,
    overrides.describedby ?? LLMS_LINK,
    `<meta name="description" content="${description}"/>`,
    `<script type="application/ld+json">${overrides.jsonLd ?? jsonLd(path)}</script>`,
    '<script type="module" src="/worktree/_astro/page.abcabc.js"></script>',
    path === "" ? (overrides.heroScript ?? HERO_SCRIPT) : "",
    `</head><body>${overrides.header ?? (path === "" ? LANDING_HEADER : path === "about" ? header({ heart: heartLink({ current: true }) }) : HEADER)}<h1>${heading}</h1>${overrides.edit ?? ""}${overrides.updated ?? (path === "" ? "" : `<p>Last updated: <time datetime="${time}">Nov 4, 2026</time></p>`)}${overrides.footer ?? ""}${overrides.controls ?? CONTROLS}${path === "" ? "" : (overrides.menu ?? MOBILE_MENU)}${landing}${path === "" ? (overrides.heroArt ?? HERO_ART) : ""}${path === "" ? (overrides.auraMark ?? AURA_MARK) : ""}${overrides.body ?? (path === "about" ? ABOUT_BODY : "")}</body></html>`,
  ].join("\n");
}

// The 404 (plan #235 Scope): the site's search, a link to Getting Started, and none of what ties a page to a URL
// it does not have: no canonical, no JSON-LD (so no BreadcrumbList to /worktree/404/).
function notFoundPage(overrides = {}) {
  return [
    "<!doctype html><html><head>",
    overrides.provider ?? THEME_PROVIDER,
    "<title>Page not found · @northguild/worktree</title>",
    overrides.og ??
      '<meta property="og:title" content="Page not found"/><meta property="og:site_name" content="@northguild/worktree"/>',
    overrides.icons ?? ICONS,
    previewTags("site"),
    overrides.head ?? "",
    "</head><body>",
    overrides.header ?? HEADER,
    overrides.controls ?? CONTROLS,
    overrides.heading ?? "<h1>fatal: no such branch</h1>",
    overrides.link ??
      '<a href="/worktree/getting-started/">Getting Started</a>',
    "</body></html>",
  ].join("\n");
}

// #309 phase 1 (D6): `/dox/` is built by Astro as a StarlightPage that is not one of the 31 pages. What it carries is what
// the build renders (read off dist/dox/index.html): `noindex`, the inline script that marks the document, the site header,
// the search and menu buttons and the settings gear, no footer, and one `astro-island` holding the
// island's chunk (`DoxPage.<hash>.js`), whose stylesheet is linked from this page alone.
const DOX_TITLE = "Dox · @northguild/worktree";
const DOX_SHELL_SCRIPT =
  "<script>document.documentElement.setAttribute('data-dox-shell','')</script>";
const DOX_ISLAND =
  '<astro-island component-url="/worktree/_astro/DoxPage.mnomno.js" client="load"><svg aria-hidden="true" focusable="false"></svg></astro-island>';
const DOX_CONTROLS = `${SEARCH_BUTTON}${MENU_BUTTON}`;
const DOX_STYLESHEET =
  '<link rel="stylesheet" href="/worktree/_astro/dox.pqrpqr.css"/>';

function doxPage(overrides = {}) {
  return [
    "<!doctype html><html><head>",
    THEME_PROVIDER,
    `<title>${overrides.title ?? DOX_TITLE}</title>`,
    overrides.robots ?? '<meta name="robots" content="noindex"/>',
    previewTags("site"),
    overrides.shell ?? DOX_SHELL_SCRIPT,
    DOX_STYLESHEET,
    "</head><body>",
    overrides.header ?? header({ dox: doxLink(true) }),
    overrides.controls ?? DOX_CONTROLS,
    overrides.island ?? DOX_ISLAND,
    overrides.extra ?? "",
    "</body></html>",
  ].join("\n");
}

// A compliant sitemap: every page but the landing carries the footer's datetime (plan 287, D1/D2); `lastmods` overrides
// a path's value, with `null` for none.
const FOOTER_DATETIME = `${DATE}T10:00:00.000Z`;
function sitemap(paths, lastmods = {}) {
  const entry = (p) => {
    const lastmod =
      lastmods[p] === undefined
        ? p === ""
          ? null
          : FOOTER_DATETIME
        : lastmods[p];
    return `<url><loc>${url(p)}</loc>${lastmod === null ? "" : `<lastmod>${lastmod}</lastmod>`}</url>`;
  };
  return `<?xml version="1.0"?><urlset>${paths.map(entry).join("")}</urlset>`;
}

async function write(dir, relative, content) {
  const target = join(dir, relative);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content);
}

const htmlPath = (path) => (path === "" ? "index.html" : `${path}/index.html`);

let dist;

beforeEach(async () => {
  dist = await mkdtemp(join(tmpdir(), "audit-dist-"));
  for (const path of PATHS) await write(dist, htmlPath(path), page(path));
  await write(dist, "404.html", notFoundPage());
  await write(dist, "dox/index.html", doxPage());
  await write(dist, "_astro/DoxPage.mnomno.js", "export const dox = 1;");
  await write(dist, "_astro/dox.pqrpqr.css", ".gmt-hive-shell{position:fixed}");
  await write(
    dist,
    "_astro/common.abcabc.css",
    `.tab>[role=tab]{display:flex;min-block-size:44px}${ENTRANCE_CSS}`,
  );
  await write(dist, "_astro/aura.abcabc.css", AURA_CSS);
  await write(dist, "_astro/header.abcabc.css", HIDE_CHIPS_CSS);
  await write(
    dist,
    "sitemap-index.xml",
    "<sitemapindex><sitemap><loc>https://northguild.dev/worktree/sitemap-0.xml</loc></sitemap></sitemapindex>",
  );
  await write(dist, "sitemap-0.xml", sitemap(PATHS));
  await write(dist, "llms.txt", llmsTxt(PATHS));
  await write(dist, "_astro/page.abcabc.js", "console.log('page');");
  await write(
    dist,
    "_astro/HeroLeaves.ghighi.js",
    'document.addEventListener("x",()=>import("./particles.jkljkl.js"));',
  );
  await write(dist, "_astro/particles.jkljkl.js", "export const effect = 1;");
  for (const file of ["favicon.svg", "favicon.ico", "apple-touch-icon.png"])
    await write(dist, file, "x");
  for (const key of ["site", ...PATHS.filter((p) => p !== "")])
    await write(dist, `og/${key}.png`, cardFile(key));
});

afterEach(async () => {
  await rm(dist, { recursive: true, force: true });
});

const rewrite = async (path, change) => {
  const file = join(dist, htmlPath(path));
  await writeFile(file, change(await readFile(file, "utf8")));
};

const audit = () => auditDist(dist, FIXTURE);

// A page whose description changes, with llms.txt kept consistent so only the rule under test can fail.
const describe_ = async (path, description) => {
  await write(dist, htmlPath(path), page(path, { description }));
  await write(dist, "llms.txt", llmsTxt(PATHS, { [path]: description }));
};

describe("auditDist", () => {
  it("passes a site that meets every rule", async () => {
    expect(await audit()).toEqual([]);
  });

  it("fails a page with no meta description, naming the page", async () => {
    await rewrite("faq", (html) =>
      html.replace(/<meta name="description"[^>]*>/, ""),
    );
    const failures = await audit();
    // The page has no description for llms.txt to be compared with, so llms.txt reports it too.
    expect(failures).toContain("/faq/: no meta description");
    expect(failures.every((f) => /faq/.test(f))).toBe(true);
  });

  it("accepts a description of exactly 155 characters and fails one of 156", async () => {
    const at = (n) => "a".repeat(n);
    await describe_("faq", at(155));
    expect(await audit()).toEqual([]);
    await describe_("faq", at(156));
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/156/);
  });

  it("counts a description's characters after entities are decoded", async () => {
    // 150 characters plus "&amp;" (one character once decoded) is 151, under the limit.
    await write(
      dist,
      htmlPath("faq"),
      page("faq", { description: `${"a".repeat(150)}&amp;` }),
    );
    await write(
      dist,
      "llms.txt",
      llmsTxt(PATHS, { faq: `${"a".repeat(150)}&` }),
    );
    expect(await audit()).toEqual([]);
  });

  // D17: the landing's description is the §4.3 index row, which is also the site default; the landing carries it
  // on purpose, so the root alone may. Everything else still fails (the test above and below).
  it("accepts the site default as the landing's own description", async () => {
    const siteDefault =
      "Docs for worktree, an open-source CLI that manages git worktrees: one per branch or issue, with env files copied and your editor opened.";
    await describe_("", siteDefault);
    expect(await audit()).toEqual([]);
  });

  it("fails a second page that repeats the landing's description", async () => {
    const siteDefault =
      "Docs for worktree, an open-source CLI that manages git worktrees: one per branch or issue, with env files copied and your editor opened.";
    await describe_("", siteDefault);
    await describe_("faq", siteDefault);
    expect(
      (await audit()).some((f) => /faq.*(site default|unique)/.test(f)),
    ).toBe(true);
  });

  it("fails a page whose description is the site default (its own description: is missing)", async () => {
    // Literal from plan §4.3's index row, which D3 makes the site default.
    const siteDefault =
      "Docs for worktree, an open-source CLI that manages git worktrees: one per branch or issue, with env files copied and your editor opened.";
    await describe_("faq", siteDefault);
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/faq.*site default/);
  });

  it("fails two pages sharing a description", async () => {
    await write(dist, htmlPath("faq"), page("faq", { description: "Same." }));
    await write(
      dist,
      htmlPath("changelog"),
      page("changelog", { description: "Same." }),
    );
    const failures = await audit();
    expect(failures.some((f) => /unique|duplicate/i.test(f))).toBe(true);
  });

  it("fails a page with no canonical link", async () => {
    await rewrite("faq", (html) =>
      html.replace(/<link rel="canonical"[^>]*>/, ""),
    );
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/canonical/);
  });

  it("fails a canonical that is not the D3 URL of the page", async () => {
    await write(
      dist,
      htmlPath("faq"),
      page("faq", { canonical: "https://northguild.dev/worktree/faq" }),
    );
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/canonical/);
  });

  it("fails a page with two canonical links", async () => {
    await rewrite("faq", (html) =>
      html.replace(
        "<meta property",
        `<link rel="canonical" href="${url("faq")}"/><meta property`,
      ),
    );
    const failures = await audit();
    expect(failures.some((f) => /canonical/.test(f))).toBe(true);
  });

  it.each([
    ["og:title", /<meta property="og:title"[^>]*>/],
    ["og:description", /<meta property="og:description"[^>]*>/],
    ["og:url", /<meta property="og:url"[^>]*>/],
    ["og:site_name", /<meta property="og:site_name"[^>]*>/],
    ["twitter:card", /<meta name="twitter:card"[^>]*>/],
  ])("fails a page missing %s", async (tag, pattern) => {
    await rewrite("faq", (html) => html.replace(pattern, ""));
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(tag);
  });

  it("fails a twitter:card that is not summary_large_image", async () => {
    await rewrite("faq", (html) =>
      html.replace("summary_large_image", "summary"),
    );
    expect((await audit()).some((f) => /twitter:card/.test(f))).toBe(true);
  });

  // #286 phase 5 (D6, D9): one failing fixture per rule, each breaking that rule alone. The values come from the plan's §8
  // table: 1200×630, 307,200 bytes, `en_US`, and the first 12 hex of the file's SHA-256 (node:crypto, above).
  describe("the share cards (#286)", () => {
    const FAQ = cardUrl("faq");
    const faqHtml = async () => readFile(join(dist, htmlPath("faq")), "utf8");
    // Points faq's tags at a card of other bytes (and a matching hash) written in place of its own.
    const replaceCard = async (bytes) => {
      await write(dist, "og/faq.png", bytes);
      await rewrite("faq", (html) =>
        html.replace(
          /og\/faq\.png\?v=[0-9a-f]{12}/g,
          `og/faq.png?v=${sha12(bytes)}`,
        ),
      );
    };

    it.each([
      ["og:image", /<meta property="og:image" [^>]*>/],
      ["twitter:image", /<meta name="twitter:image" [^>]*>/],
      ["og:image:alt", /<meta property="og:image:alt"[^>]*>/],
      ["twitter:image:alt", /<meta name="twitter:image:alt"[^>]*>/],
    ])("fails a page missing %s", async (tag, pattern) => {
      await rewrite("faq", (html) => html.replace(pattern, ""));
      const failures = await audit();
      expect(failures).toEqual([`/faq/: no ${tag} tag`]);
    });

    it.each([
      ["a relative URL", FAQ.replace(ORIGIN, "/worktree/")],
      ["no ?v= query", `${ORIGIN}og/faq.png`],
      ["uppercase hex", FAQ.replace(/v=.*/, (v) => v.toUpperCase())],
      ["eleven hex characters", FAQ.slice(0, -1)],
      ["thirteen hex characters", `${FAQ}0`],
      ["a second query", `${FAQ}&x=1`],
    ])("fails an og:image with %s", async (_name, bad) => {
      await rewrite("faq", (html) => html.replaceAll(FAQ, bad));
      expect(await audit()).toEqual([
        `/faq/: og:image is ${bad}, expected ${ORIGIN}og/<key>.png?v=<12 lowercase hex>`,
      ]);
    });

    it("fails an og:image whose file is not in the build", async () => {
      await rm(join(dist, "og/faq.png"));
      expect(await audit()).toEqual([
        `/faq/: og:image ${FAQ} is not a file in the build`,
      ]);
    });

    it("reads the file behind the ?v= query, not a file named with it", async () => {
      // A static file server ignores a URL's query. Other bytes, so another hash: the file is `og/faq.png`, and no file
      // named `faq.png?v=...` exists.
      await replaceCard(Buffer.concat([png(1200, 630), Buffer.from("again")]));
      expect(await audit()).toEqual([]);
    });

    it("fails a ?v= that is not the file's SHA-256, naming the file's", async () => {
      const wrong = "0123456789ab";
      await rewrite("faq", (html) =>
        html.replaceAll(`?v=${sha12(cardFile("faq"))}`, `?v=${wrong}`),
      );
      expect(await audit()).toEqual([
        `/faq/: og:image ?v=${wrong} is not the first 12 hex of the file's SHA-256 (${sha12(cardFile("faq"))})`,
      ]);
    });

    it("fails a card that is a JPEG, even with the right hash and the right size", async () => {
      await replaceCard(jpeg(1200, 630));
      expect(await audit()).toEqual([
        `/faq/: og:image ${cardUrl("faq", jpeg(1200, 630))} is not a PNG (by its own header)`,
      ]);
    });

    it("fails a card that is not an image", async () => {
      await replaceCard(Buffer.from("x"));
      expect(await audit()).toEqual([
        `/faq/: og:image ${cardUrl("faq", Buffer.from("x"))} is not a PNG (by its own header)`,
      ]);
    });

    it("fails a card that is not 1200×630, the tags still saying 1200×630", async () => {
      await replaceCard(png(1440, 756));
      expect(await audit()).toEqual([
        "/faq/: og:image is 1440×756, expected 1200×630",
      ]);
    });

    it("accepts a card of exactly 307,200 bytes and fails one of 307,201", async () => {
      // 307,200 = 300 × 1024, the issue's WhatsApp limit.
      const at = (n) => Buffer.concat([png(1200, 630), Buffer.alloc(n - 33)]);
      await replaceCard(at(307_200));
      expect(await audit()).toEqual([]);
      await replaceCard(at(307_201));
      expect(await audit()).toEqual([
        "/faq/: og:image is 307201 bytes, over the 307200-byte limit",
      ]);
    });

    it.each([
      [
        "a JPEG",
        "image/jpeg",
        "og:image:type is image/jpeg, expected image/png",
      ],
      ["nothing", undefined, "og:image:type is missing, expected image/png"],
    ])("fails an og:image:type of %s", async (_name, type, failure) => {
      await rewrite("faq", (html) =>
        html.replace(
          '<meta property="og:image:type" content="image/png"/>',
          type ? `<meta property="og:image:type" content="${type}"/>` : "",
        ),
      );
      expect(await audit()).toEqual([`/faq/: ${failure}`]);
    });

    it.each([
      ["width", "1200", "1201", "1201×630"],
      ["height", "630", "631", "1200×631"],
    ])("fails an og:image:%s that is not the card's", async (name, good, bad, said) => {
      await rewrite("faq", (html) =>
        html.replace(
          `<meta property="og:image:${name}" content="${good}"/>`,
          `<meta property="og:image:${name}" content="${bad}"/>`,
        ),
      );
      expect(await audit()).toEqual([
        `/faq/: og:image:width and og:image:height say ${said}, expected 1200×630`,
      ]);
    });

    it("fails a twitter:image that is not the og:image", async () => {
      const other = cardUrl("site");
      await rewrite("faq", (html) =>
        html.replace(
          `<meta name="twitter:image" content="${FAQ}"/>`,
          `<meta name="twitter:image" content="${other}"/>`,
        ),
      );
      expect(await audit()).toEqual([
        `/faq/: twitter:image is ${other}, expected the og:image (${FAQ})`,
      ]);
    });

    it.each([
      ["Starlight's own en", "en", "og:locale is en, expected en_US"],
      ["a bare language", "en-US", "og:locale is en-US, expected en_US"],
    ])("fails an og:locale of %s", async (_name, locale, failure) => {
      await rewrite("faq", (html) =>
        html.replace('content="en_US"', `content="${locale}"`),
      );
      expect(await audit()).toEqual([`/faq/: ${failure}`]);
    });

    it("fails a page with no og:locale and one with two", async () => {
      const tag = '<meta property="og:locale" content="en_US"/>';
      await rewrite("faq", (html) => html.replace(tag, ""));
      expect(await audit()).toEqual([
        "/faq/: 0 og:locale tags, expected exactly 1",
      ]);
      await rewrite("faq", (html) =>
        html.replace("</head>", `${tag}${tag}</head>`),
      );
      expect(await audit()).toEqual([
        "/faq/: 2 og:locale tags, expected exactly 1",
      ]);
    });

    it.each([
      ["og:image:alt", "property"],
      ["twitter:image:alt", "name"],
    ])("fails an %s that is the page's title", async (tag, kind) => {
      await rewrite("faq", (html) =>
        html.replace(
          `<meta ${kind}="${tag}" content="${altOf("faq")}"/>`,
          `<meta ${kind}="${tag}" content="faq"/>`,
        ),
      );
      expect(await audit()).toEqual([
        `/faq/: ${tag} is the page's title ("faq"), not a description of the card`,
      ]);
    });

    it("reads the title from og:title, entities decoded, as the audit does elsewhere", async () => {
      await rewrite("faq", (html) =>
        html
          .replace('og:title" content="faq"', 'og:title" content="Q &amp; A"')
          .replace("<title>faq ·", "<title>Q &amp; A ·")
          .replace(altOf("faq"), "Q &amp; A")
          .replace(altOf("faq"), "Q &amp; A"),
      );
      const failures = (await audit()).filter((f) => f.includes("title"));
      expect(failures).toEqual([
        `/faq/: og:image:alt is the page's title ("Q & A"), not a description of the card`,
        `/faq/: twitter:image:alt is the page's title ("Q & A"), not a description of the card`,
      ]);
    });

    it("fails a page that names the site card instead of its own", async () => {
      const site = cardUrl("site");
      await rewrite("faq", (html) => html.replaceAll(FAQ, site));
      expect(await audit()).toEqual([
        `/faq/: og:image is the site card, expected the page's own (${ORIGIN}og/faq.png)`,
      ]);
    });

    it("fails a page that names another page's card", async () => {
      await rewrite("faq", (html) =>
        html.replaceAll(FAQ, cardUrl("changelog")),
      );
      expect(await audit()).toEqual([
        "/faq/: og:image names the card changelog, expected faq",
      ]);
    });

    it("keys a nested page by its route id, slash kept", async () => {
      await rewrite("commands/branch", (html) =>
        html.replaceAll(cardUrl("commands/branch"), cardUrl("commands")),
      );
      expect(await audit()).toEqual([
        "/commands/branch/: og:image names the card commands, expected commands/branch",
      ]);
    });

    it("fails the landing when it names a page's card instead of the site card", async () => {
      await rewrite("", (html) =>
        html.replaceAll(cardUrl("site"), cardUrl("faq")),
      );
      expect(await audit()).toEqual([
        "/ (root): og:image names the card faq, expected site",
      ]);
    });

    // The 404 and /dox/ have rule sets of their own, so the share rules run from auditSite and auditDox for them, with the
    // site card as the key; a 404 and a /dox/ that break a rule are named by their own prefix.
    it("fails the 404 for a rule broken, and for a card that is not the site's", async () => {
      await write(dist, "404.html", notFoundPage());
      await rewrite("", (html) => html); // the landing is untouched
      const file = join(dist, "404.html");
      const html = await readFile(file, "utf8");
      await writeFile(file, html.replaceAll(cardUrl("site"), cardUrl("faq")));
      expect(await audit()).toEqual([
        "404.html: og:image names the card faq, expected site",
      ]);
      await writeFile(file, html.replace('content="en_US"', 'content="en"'));
      expect(await audit()).toEqual([
        "404.html: og:locale is en, expected en_US",
      ]);
    });

    it("fails /dox/ for a rule broken, and for a card that is not the site's", async () => {
      const file = join(dist, "dox/index.html");
      const html = await readFile(file, "utf8");
      await writeFile(file, html.replaceAll(cardUrl("site"), cardUrl("faq")));
      expect(await audit()).toEqual([
        "/dox/: og:image names the card faq, expected site",
      ]);
      await writeFile(
        file,
        html.replace(/<meta name="twitter:image:alt"[^>]*>/, ""),
      );
      expect(await audit()).toEqual(["/dox/: no twitter:image:alt tag"]);
    });

    it("fails the 404 and /dox/ for a card that is the page's title", async () => {
      const file = join(dist, "404.html");
      const html = await readFile(file, "utf8");
      await writeFile(file, html.replaceAll(altOf("site"), "Page not found"));
      expect(await audit()).toEqual([
        `404.html: og:image:alt is the page's title ("Page not found"), not a description of the card`,
        `404.html: twitter:image:alt is the page's title ("Page not found"), not a description of the card`,
      ]);
      expect(await faqHtml()).toContain(FAQ);
    });
  });

  describe("the favicon (plan §9 Q3)", () => {
    it("fails a page that links no icon", async () => {
      await write(dist, htmlPath("faq"), page("faq", { icons: "" }));
      expect(await audit()).toEqual([
        '/faq/: no favicon (a <link rel="icon">)',
      ]);
    });

    it("fails a touch icon alone: it is not a favicon", async () => {
      await write(
        dist,
        htmlPath("faq"),
        page("faq", {
          icons:
            '<link rel="apple-touch-icon" href="/worktree/apple-touch-icon.png"/>',
        }),
      );
      expect(await audit()).toEqual([
        '/faq/: no favicon (a <link rel="icon">)',
      ]);
    });

    // The defect this rule was written for: Starlight links /worktree/favicon.svg by default, and nothing supplied it.
    it("fails an icon link whose file is not in the build, on every page and the 404", async () => {
      await rm(join(dist, "favicon.svg"));
      const failures = await audit();
      expect(failures).toHaveLength(PATHS.length + 1);
      expect(failures).toContain(
        "/faq/: shortcut icon /worktree/favicon.svg is not a file in the build",
      );
      expect(failures).toContain(
        "404.html: shortcut icon /worktree/favicon.svg is not a file in the build",
      );
    });

    it("fails an icon link outside the site", async () => {
      await write(
        dist,
        htmlPath("faq"),
        page("faq", {
          icons: '<link rel="icon" href="/favicon.ico"/>',
        }),
      );
      expect(await audit()).toEqual([
        "/faq/: icon /favicon.ico is not a file in the build",
      ]);
    });

    it("fails an icon link that names a directory, a path through a file, or nothing", async () => {
      await write(
        dist,
        htmlPath("faq"),
        page("faq", {
          icons:
            '<link rel="icon" href="/worktree/faq/"/><link rel="icon" href="/worktree/favicon.ico/x"/><link rel="icon" href=""/><link rel="icon" href="/worktree/"/>',
        }),
      );
      expect(await audit()).toEqual([
        "/faq/: icon /worktree/faq/ is not a file in the build",
        "/faq/: icon /worktree/favicon.ico/x is not a file in the build",
        "/faq/: icon (no href) is not a file in the build",
        "/faq/: icon /worktree/ is not a file in the build",
      ]);
    });

    it("fails a 404 that links no icon", async () => {
      await write(dist, "404.html", notFoundPage({ icons: "" }));
      expect(await audit()).toEqual([
        '404.html: no favicon (a <link rel="icon">)',
      ]);
    });
  });

  // D9 with GMT's middle dot (the user, 2026-11-04): a title is its og:title and the site's name joined by " · ", or its
  // og:title alone where that already names the site. Starlight's default pipe, or any other delimiter, fails.
  describe("the title", () => {
    it.each([
      ["the pipe", " | "],
      ["a dash", " - "],
    ])("fails a page title joined with %s", async (_label, delimiter) => {
      await rewrite("faq", (html) =>
        html.replace(
          " · @northguild/worktree</title>",
          `${delimiter}@northguild/worktree</title>`,
        ),
      );
      expect(await audit()).toEqual([
        `/faq/: title is "faq${delimiter}@northguild/worktree", expected "faq · @northguild/worktree"`,
      ]);
    });

    it("fails a title that repeats a site name its page title already carries", async () => {
      await rewrite("faq", (html) =>
        html
          .replace(
            '<meta property="og:title" content="faq"/>',
            '<meta property="og:title" content="faq for @northguild/worktree"/>',
          )
          .replace(
            "<title>faq · @northguild/worktree</title>",
            "<title>faq for @northguild/worktree · @northguild/worktree</title>",
          ),
      );
      expect(await audit()).toEqual([
        '/faq/: title is "faq for @northguild/worktree · @northguild/worktree", expected "faq for @northguild/worktree"',
      ]);
    });

    it("fails a page with no <title>", async () => {
      await rewrite("faq", (html) => html.replace(/<title>[^<]*<\/title>/, ""));
      expect(await audit()).toEqual(["/faq/: no <title>"]);
    });

    it("fails a 404 title that uses the pipe", async () => {
      await write(
        dist,
        "404.html",
        notFoundPage().replace(
          "Page not found · @northguild/worktree",
          "Page not found | @northguild/worktree",
        ),
      );
      expect(await audit()).toEqual([
        '404.html: title is "Page not found | @northguild/worktree", expected "Page not found · @northguild/worktree"',
      ]);
    });

    it("fails a 404 whose title cannot be checked (no og:title)", async () => {
      await write(dist, "404.html", notFoundPage({ og: "" }));
      expect(await audit()).toEqual([
        "404.html: the title cannot be checked: no og:title or og:site_name",
      ]);
    });
  });

  it("fails a nested page that has no BreadcrumbList", async () => {
    await write(
      dist,
      htmlPath("faq"),
      page("faq", {
        jsonLd: jsonLd("").replace(/"WebSite"|"Organization"/g, '"Thing"'),
      }),
    );
    expect((await audit()).length).toBeGreaterThan(0);
  });

  it("fails the root page when it carries a BreadcrumbList", async () => {
    await write(dist, htmlPath(""), page("", { jsonLd: jsonLd("faq") }));
    expect((await audit()).some((f) => /JSON-LD/.test(f))).toBe(true);
  });

  it("fails a page with no JSON-LD", async () => {
    await rewrite("faq", (html) =>
      html.replace(/<script type="application\/ld\+json">.*?<\/script>/, ""),
    );
    expect((await audit()).some((f) => /JSON-LD/.test(f))).toBe(true);
  });

  it("fails a page whose JSON-LD is not valid JSON", async () => {
    await write(dist, htmlPath("faq"), page("faq", { jsonLd: "{not json" }));
    expect((await audit()).some((f) => /JSON-LD/.test(f))).toBe(true);
  });

  it("fails a sitemap missing a page", async () => {
    await write(
      dist,
      "sitemap-0.xml",
      sitemap(PATHS.filter((p) => p !== "faq")),
    );
    const failures = await audit();
    expect(
      failures.some((f) => /sitemap/i.test(f) && f.includes(url("faq"))),
    ).toBe(true);
  });

  it("fails a sitemap that lacks /getting-started/ (30 URLs are expected, not 29)", async () => {
    await write(
      dist,
      "sitemap-0.xml",
      sitemap(PATHS.filter((p) => p !== "getting-started")),
    );
    expect(
      (await audit()).some(
        (f) => /sitemap/i.test(f) && f.includes(url("getting-started")),
      ),
    ).toBe(true);
  });

  // <lastmod> (plan 287, D1/D2): the footer's datetime on every page but the landing, which has no footer and none.
  // The values are decided by the footer fixture (`${DATE}T10:00:00.000Z`) and the sitemaps.org W3C Datetime profile.
  const lastmodFailures = async () =>
    (await audit()).filter((f) => /lastmod/.test(f));

  it("fails a page missing its lastmod", async () => {
    await write(dist, "sitemap-0.xml", sitemap(PATHS, { faq: null }));
    const failures = await lastmodFailures();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(url("faq"));
    expect(failures[0]).toMatch(/no lastmod/);
  });

  it("fails the landing carrying a lastmod", async () => {
    await write(dist, "sitemap-0.xml", sitemap(PATHS, { "": FOOTER_DATETIME }));
    const failures = await lastmodFailures();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(url(""));
  });

  it("fails a lastmod that differs from the footer date", async () => {
    await write(
      dist,
      "sitemap-0.xml",
      sitemap(PATHS, { faq: "2026-11-05T10:00:00.000Z" }),
    );
    const failures = await lastmodFailures();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/differs from the footer date/);
  });

  it("fails a lastmod that is not a W3C Datetime", async () => {
    // Not a date at all, and a date with no zone designator after its time.
    for (const bad of ["Nov 4, 2026", `${DATE}T10:00:00`, "20261104"]) {
      await write(dist, "sitemap-0.xml", sitemap(PATHS, { faq: bad }));
      expect(
        (await lastmodFailures()).some((f) => /not a W3C Datetime/.test(f)),
        bad,
      ).toBe(true);
    }
  });

  it("accepts a lastmod that is a W3C Datetime equal to the footer's", async () => {
    await write(dist, "sitemap-0.xml", sitemap(PATHS));
    expect(await lastmodFailures()).toEqual([]);
  });

  // Hashed names under _astro/ (plan 287, D5 and §4.2): `immutable` is safe only if a name changes with its content.
  // The accepted names are measured on a real build (docs/dist/_astro/, 2026-11-08): `common.xqO6OrSB.css`,
  // `client.SkQ_jZIB.js` (a `_` in the hash) and Expressive Code's five-character `ec.0vx5m.js`. A hash that is
  // absent, or shorter than five characters, is the case the rule exists for.
  const hashFailures = async () =>
    (await audit()).filter((f) => /hash/.test(f));

  it("accepts the hashed names a real build emits", async () => {
    for (const name of [
      "common.xqO6OrSB.css",
      "client.SkQ_jZIB.js",
      "ec.0vx5m.js",
      "x.ab-cd.js",
    ])
      await write(dist, `_astro/${name}`, "x");
    expect(await hashFailures()).toEqual([]);
  });

  it("fails a file under _astro/ with no hash in its name, and names it", async () => {
    await write(dist, "_astro/runtime.js", "x");
    const failures = await hashFailures();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("_astro/runtime.js");
  });

  it("fails a hash shorter than five characters", async () => {
    await write(dist, "_astro/runtime.abcd.js", "x");
    const failures = await hashFailures();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("_astro/runtime.abcd.js");
  });

  it("fails an unhashed file in a subfolder of _astro/", async () => {
    await write(dist, "_astro/sub/plain.css", "x");
    expect((await hashFailures())[0]).toContain("_astro/sub/plain.css");
  });

  it("does not require a hash outside _astro/", async () => {
    await write(dist, "fonts/plain.woff2", "x");
    expect(await hashFailures()).toEqual([]);
  });

  // Page size (plan 287, D10): Apple TN3156 says "The main resource located at the previewed link is limited to 1 MB."
  // The plan reads 1 MB as 1,048,576 bytes, so the boundary values are 1,048,576 (passes) and 1,048,577 (fails),
  // by arithmetic: 1024 * 1024 = 1,048,576. Sizes are the bytes on disk, not characters.
  const sizeFailures = async () =>
    (await audit()).filter((f) => /bytes/.test(f));
  const padTo = (html, bytes) =>
    html + " ".repeat(bytes - Buffer.byteLength(html));

  it("fails a page of 1,048,577 bytes, naming the page and its size", async () => {
    await write(dist, "faq/index.html", padTo(page("faq"), 1_048_577));
    const failures = await sizeFailures();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("faq/index.html");
    expect(failures[0]).toContain("1048577 bytes");
  });

  it("passes a page of exactly 1,048,576 bytes", async () => {
    await write(dist, "faq/index.html", padTo(page("faq"), 1_048_576));
    expect(await sizeFailures()).toEqual([]);
  });

  it("fails the landing and the 404 over the limit, naming each", async () => {
    await write(dist, "index.html", padTo(page(""), 1_048_577));
    await write(dist, "404.html", padTo(notFoundPage(), 1_048_577));
    const failures = await sizeFailures();
    expect(failures).toHaveLength(2);
    expect(failures.some((f) => f.startsWith("index.html:"))).toBe(true);
    expect(failures.some((f) => f.startsWith("404.html:"))).toBe(true);
  });

  it("fails a sitemap with an extra URL", async () => {
    await write(dist, "sitemap-0.xml", sitemap([...PATHS, "extra"]));
    expect(
      (await audit()).some(
        (f) => /sitemap/i.test(f) && f.includes(url("extra")),
      ),
    ).toBe(true);
  });

  it("fails when 404.html is missing", async () => {
    await rm(join(dist, "404.html"));
    expect((await audit()).some((f) => /404/.test(f))).toBe(true);
  });

  // D17 replaces the old "root carries Getting Started text" rule (finding 1: the root must be a real page, not a
  // redirect): the landing must be a real page with a heading and a "Get started" link to /getting-started/.
  it("fails a landing with no Get started link", async () => {
    await rewrite("", (html) =>
      html.replace(
        /<a [^>]*class="sl-link-button primary">Get started<\/a>/,
        "",
      ),
    );
    expect((await audit()).some((f) => /landing.*Get started/.test(f))).toBe(
      true,
    );
  });

  it("fails a landing whose Get started link goes elsewhere", async () => {
    await rewrite("", (html) =>
      html.replace("/worktree/getting-started/", "/worktree/faq/"),
    );
    expect((await audit()).some((f) => /landing.*Get started/.test(f))).toBe(
      true,
    );
  });

  it("fails a landing with no heading", async () => {
    await rewrite("", (html) => html.replace(/<h1>[^<]*<\/h1>/, ""));
    expect((await audit()).some((f) => /landing.*heading/.test(f))).toBe(true);
  });

  it("fails a Getting Started page with no BreadcrumbList (it is nested now)", async () => {
    await write(
      dist,
      htmlPath("getting-started"),
      page("getting-started", {
        jsonLd: JSON.stringify({
          "@context": "https://schema.org",
          "@graph": ["SoftwareApplication", "WebSite", "Organization"].map(
            (type) => ({ "@type": type }),
          ),
        }),
      }),
    );
    expect(
      (await audit()).some((f) => /getting-started.*JSON-LD/.test(f)),
    ).toBe(true);
  });

  it("fails a build whose old root no longer answers at /getting-started/", async () => {
    await rm(join(dist, "getting-started"), { recursive: true });
    expect((await audit()).some((f) => /getting-started/.test(f))).toBe(true);
  });

  it("fails when shuding/nextra appears in any file", async () => {
    await write(dist, "_astro/old.js", "// https://github.com/shuding/nextra");
    expect((await audit()).some((f) => /shuding\/nextra/.test(f))).toBe(true);
  });

  it("fails a missing expected page file", async () => {
    await rm(join(dist, "faq"), { recursive: true });
    expect((await audit()).some((f) => /faq/.test(f))).toBe(true);
  });

  // llms.txt (D13, plan §4.8): the same 31 URLs as the sitemap, each with a title and the page's description.
  it("fails when llms.txt is missing", async () => {
    await rm(join(dist, "llms.txt"));
    expect((await audit()).some((f) => /llms\.txt/.test(f))).toBe(true);
  });

  it("fails an llms.txt that omits a page", async () => {
    await write(dist, "llms.txt", llmsTxt(PATHS.filter((p) => p !== "faq")));
    const failures = await audit();
    expect(
      failures.some((f) => /llms\.txt/.test(f) && f.includes(url("faq"))),
    ).toBe(true);
  });

  it("fails an llms.txt with a URL that is not one of the pages", async () => {
    await write(dist, "llms.txt", llmsTxt([...PATHS, "extra"]));
    expect(
      (await audit()).some(
        (f) => /llms\.txt/.test(f) && f.includes(url("extra")),
      ),
    ).toBe(true);
  });

  it("fails an llms.txt item with no description", async () => {
    const text = (await readFile(join(dist, "llms.txt"), "utf8")).replace(
      `: ${descriptionOf("faq")}`,
      "",
    );
    await write(dist, "llms.txt", text);
    expect((await audit()).some((f) => /llms\.txt.*faq/.test(f))).toBe(true);
  });

  it("fails an llms.txt item whose description is not the page's own", async () => {
    const text = (await readFile(join(dist, "llms.txt"), "utf8")).replace(
      descriptionOf("faq"),
      "Something else.",
    );
    await write(dist, "llms.txt", text);
    expect((await audit()).some((f) => /llms\.txt.*faq/.test(f))).toBe(true);
  });

  it("fails an llms.txt without the H1 the format requires", async () => {
    const text = (await readFile(join(dist, "llms.txt"), "utf8")).replace(
      /^# .*\n/,
      "",
    );
    await write(dist, "llms.txt", text);
    expect((await audit()).some((f) => /llms\.txt.*H1/.test(f))).toBe(true);
  });

  // D9 / llmstxt.org: "Optional" is for links an agent can skip; the changelog and the About page (#398) go there.
  it("fails an llms.txt that lists the changelog under ## Documentation", async () => {
    await write(
      dist,
      "llms.txt",
      llmsTxt(PATHS, {}, { changelog: "Documentation" }),
    );
    expect(await audit()).toContain(
      `llms.txt: ${url("changelog")} is under "## Documentation", expected "## Optional"`,
    );
  });

  it("fails an llms.txt that lists the About page under ## Documentation", async () => {
    await write(
      dist,
      "llms.txt",
      llmsTxt(PATHS, {}, { about: "Documentation" }),
    );
    expect(await audit()).toContain(
      `llms.txt: ${url("about")} is under "## Documentation", expected "## Optional"`,
    );
  });

  it("fails an llms.txt that lists another page under ## Optional", async () => {
    await write(dist, "llms.txt", llmsTxt(PATHS, {}, { faq: "Optional" }));
    expect(await audit()).toContain(
      `llms.txt: ${url("faq")} is under "## Optional", expected "## Documentation"`,
    );
  });

  // D8: the describedby link to llms.txt, on the 31 pages and not on the 404.
  describe("the describedby link to llms.txt (D8)", () => {
    const LLMS_URL = "https://northguild.dev/worktree/llms.txt";

    it("fails a page with no describedby link", async () => {
      await write(dist, htmlPath("faq"), page("faq", { describedby: "" }));
      expect(await audit()).toEqual([
        "/faq/: 0 describedby links, expected exactly 1",
      ]);
    });

    it("fails a page with two describedby links", async () => {
      await write(
        dist,
        htmlPath("faq"),
        page("faq", { describedby: `${LLMS_LINK}${LLMS_LINK}` }),
      );
      expect(await audit()).toEqual([
        "/faq/: 2 describedby links, expected exactly 1",
      ]);
    });

    it("fails a link whose type is not text/plain", async () => {
      await write(
        dist,
        htmlPath("faq"),
        page("faq", {
          describedby: LLMS_LINK.replace("text/plain", "text/html"),
        }),
      );
      expect(await audit()).toEqual([
        "/faq/: describedby link has type text/html, expected text/plain",
      ]);
    });

    it("fails a link with no type", async () => {
      await write(
        dist,
        htmlPath("faq"),
        page("faq", {
          describedby: LLMS_LINK.replace(' type="text/plain"', ""),
        }),
      );
      expect(await audit()).toEqual([
        "/faq/: describedby link has type (none), expected text/plain",
      ]);
    });

    it("fails a relative href: crawlers are given the absolute URL", async () => {
      await write(
        dist,
        htmlPath("faq"),
        page("faq", {
          describedby: LLMS_LINK.replace(LLMS_URL, "/worktree/llms.txt"),
        }),
      );
      expect(await audit()).toEqual([
        `/faq/: describedby link href is /worktree/llms.txt, expected ${LLMS_URL}`,
      ]);
    });

    it("fails on every page when the file it names is not in the build", async () => {
      await rm(join(dist, "llms.txt"));
      const failures = await audit();
      expect(failures).toContain(
        `/faq/: describedby link ${LLMS_URL} is not a file in the build`,
      );
      expect(failures).toContain(
        `/ (root): describedby link ${LLMS_URL} is not a file in the build`,
      );
    });

    it("fails a 404 that carries the link: it is not a page of the site", async () => {
      await write(dist, "404.html", notFoundPage({ head: LLMS_LINK }));
      expect(await audit()).toEqual([
        "404.html: has a describedby link, but /404/ is not a page of the site",
      ]);
    });
  });

  // Last updated (D11): the page's <time> equals the independently computed date.
  it("fails a page whose last-updated date differs from the expected date", async () => {
    await write(
      dist,
      htmlPath("faq"),
      page("faq", { time: "2026-11-03T22:00:00.000Z" }),
    );
    // The sitemap follows the footer, so only the date rule fails.
    await write(
      dist,
      "sitemap-0.xml",
      sitemap(PATHS, { faq: "2026-11-03T22:00:00.000Z" }),
    );
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/faq.*2026-11-03.*2026-11-04/);
  });

  it("fails a page with no last-updated date", async () => {
    await write(dist, htmlPath("faq"), page("faq", { updated: "" }));
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/faq.*last updated/i);
  });

  // No "Edit page" link anywhere (the user, 2026-11-04: "What do we need a useless edit link for?").
  it("fails a page that carries an edit link to GitHub", async () => {
    await write(dist, htmlPath("faq"), page("faq", { edit: EDIT_LINK }));
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/faq.*edit link/i);
  });

  it("fails a landing that carries an edit link to GitHub", async () => {
    await write(dist, htmlPath(""), page("", { edit: EDIT_LINK }));
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/^\/ \(root\).*edit link/i);
  });

  it("does not take a link to a GitHub file for an edit link", async () => {
    await write(
      dist,
      htmlPath("faq"),
      page("faq", {
        body: '<a href="https://github.com/northguild/worktree/blob/main/README.md">README</a>',
      }),
    );
    expect(await audit()).toEqual([]);
  });

  // Phase 15 (the user, 2026-11-04): "ditch the footer" on the landing. The root is still one of the 31 pages, so
  // the date rule turns around there: the footer that carried it is gone.

  it("fails a landing that carries a last-updated date", async () => {
    await write(
      dist,
      htmlPath(""),
      page("", {
        updated: `<p>Last updated: <time datetime="${DATE}T10:00:00.000Z">Nov 4, 2026</time></p>`,
      }),
    );
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/^\/ \(root\).*last updated/i);
  });

  it("fails a landing that carries the project footer", async () => {
    await write(dist, htmlPath(""), page("", { footer: PROJECT_FOOTER }));
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/^\/ \(root\).*footer/i);
  });

  it("fails a page that carries the project footer", async () => {
    await write(dist, htmlPath("faq"), page("faq", { footer: PROJECT_FOOTER }));
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/faq.*project footer/i);
  });

  it("fails a page that lists the maintainers, whatever the block is called", async () => {
    await write(dist, htmlPath("faq"), page("faq", { footer: MAINTAINERS }));
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/faq.*project footer/i);
  });

  it("fails a page with the footer's CLI version line", async () => {
    await write(
      dist,
      htmlPath("faq"),
      page("faq", { footer: "<div>CLI Version: v2.1.2</div>" }),
    );
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/faq.*project footer/i);
  });

  // Phase 15 (the user, 2026-11-04): "skip the install button, install and where to next parts in the front page. Just
  // keep the hero with one getting started button". The removed parts were a second hero action and two `##` sections.
  it("fails a landing with a second action beside Get started", async () => {
    await write(
      dist,
      htmlPath(""),
      page("", {
        body: '<a href="#install" class="sl-link-button secondary">Install</a>',
      }),
    );
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/^\/ \(root\).*2 actions/);
  });

  // The user, 2026-11-08: "we are missing an 'Ask Dox' button in the landing page"; #309 D2 makes it a link to /dox/.
  it("fails a landing with no Ask Dox link", async () => {
    await rewrite("", (html) => html.replace(ASK_DOX, ""));
    expect(await audit()).toEqual([
      '/ (root): the landing has 0 "Ask Dox" links to /worktree/dox/, expected 1',
    ]);
  });

  it("fails an Ask Dox link that goes elsewhere", async () => {
    await rewrite("", (html) =>
      html.replace(
        ASK_DOX,
        ASK_DOX.replace("/worktree/dox/", "/worktree/faq/"),
      ),
    );
    expect(await audit()).toEqual([
      '/ (root): the landing has 0 "Ask Dox" links to /worktree/dox/, expected 1',
    ]);
  });

  it("fails two Ask Dox links", async () => {
    await rewrite("", (html) => html.replace(ASK_DOX, ASK_DOX + ASK_DOX));
    expect(await audit()).toEqual([
      '/ (root): the landing has 2 "Ask Dox" links to /worktree/dox/, expected 1',
    ]);
  });

  it("fails an Ask Dox that is a button, whose drawer is gone", async () => {
    await rewrite("", (html) =>
      html.replace(
        ASK_DOX,
        ASK_DOX + '<button type="button" class="ask-dox">Ask Dox</button>',
      ),
    );
    expect(await audit()).toEqual([
      '/ (root): "Ask Dox" is a button; it must be a link to /worktree/dox/',
    ]);
  });

  it("fails a landing that has sections below the hero again", async () => {
    await write(
      dist,
      htmlPath(""),
      page("", { body: '<h2 id="install">Install</h2>' }),
    );
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/^\/ \(root\).*section/);
  });

  // Phase 15: the header and the footer each draw the NorthGuild mark, whose gradients are found by id; HTML requires
  // an id to be unique in its document (HTML Living Standard, "the id attribute").
  it("fails a page with the same id twice", async () => {
    await write(
      dist,
      htmlPath("faq"),
      page("faq", {
        body: '<svg aria-hidden="true"><linearGradient id="ng-mark-pane"></linearGradient></svg><svg aria-hidden="true"><linearGradient id="ng-mark-pane"></linearGradient></svg>',
      }),
    );
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/faq.*id "ng-mark-pane".*2 times/);
  });

  // Phase 15 (the user, 2026-11-04): "let's stick to the version [of the logo] in the header". The second version
  // was the GitHub avatar of the northguild organisation, github.com/northguild.png, in the footer.
  it("fails a page that shows the organisation's GitHub avatar as a second logo", async () => {
    await write(
      dist,
      htmlPath("faq"),
      page("faq", {
        footer: `<div><img src="https://github.com/northguild.png?size=64" alt="northguild"></div>`,
      }),
    );
    const failures = await audit();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/faq.*github\.com\/northguild\.png/);
  });

  it("does not take a maintainer's avatar for the organisation's", async () => {
    await write(
      dist,
      htmlPath("faq"),
      page("faq", {
        body: `<p><img src="https://github.com/baldurpan.png?size=64" alt="Baldur"></p>`,
      }),
    );
    expect(await audit()).toEqual([]);
  });

  it("does not require a date on 404.html (it is not one of the 31 pages)", async () => {
    // beforeEach's 404.html has none, and the compliant site passes.
    expect(await audit()).toEqual([]);
  });

  describe("accessible names", () => {
    // The control under test beside a search button, which a page always has.
    const withControls = (path, controls) =>
      write(
        dist,
        htmlPath(path),
        page(path, {
          controls: `${SEARCH_BUTTON}${controls}`,
        }),
      );

    it("fails an icon-only button with no accessible name, naming the page", async () => {
      await withControls(
        "faq",
        '<button class="x"><svg aria-hidden="true"></svg></button>',
      );
      const failures = await audit();
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatch(/faq.*button.*accessible name/);
    });

    it("fails an empty aria-label, which names nothing", async () => {
      await withControls(
        "faq",
        '<button aria-label=""><svg aria-hidden="true"></svg></button>',
      );
      expect((await audit()).some((f) => /faq.*accessible name/.test(f))).toBe(
        true,
      );
    });

    it("accepts a name from visible text, aria-labelledby, aria-label or title", async () => {
      await withControls(
        "faq",
        '<button>Cancel</button><button aria-labelledby="a"><svg aria-hidden="true"></svg></button><button aria-label="Close"><svg aria-hidden="true"></svg></button><button title="Copy"><div></div></button>',
      );
      expect(await audit()).toEqual([]);
    });

    it("fails an icon-only button on 404.html too", async () => {
      await write(
        dist,
        "404.html",
        notFoundPage({ controls: "<button><svg></svg></button>" }),
      );
      expect((await audit()).some((f) => /404.*accessible name/.test(f))).toBe(
        true,
      );
    });

    // WCAG 2.5.3 Label in Name: the accessible name contains the visible label text.
    it("fails a button whose aria-label leaves out its visible text", async () => {
      await withControls("faq", '<button aria-label="Go">Search docs</button>');
      expect((await audit()).some((f) => /faq.*Search docs/.test(f))).toBe(
        true,
      );
    });

    it("accepts an aria-label that contains its visible text, in any case", async () => {
      await withControls(
        "faq",
        '<button aria-label="Open the Search dialog">search</button>',
      );
      expect(await audit()).toEqual([]);
    });

    it("does not count screen-reader-only or shortcut-hint text as the visible label", async () => {
      await withControls(
        "faq",
        '<button aria-label="Search"><span class="sr-only">Find</span><kbd>Ctrl</kbd></button>',
      );
      expect(await audit()).toEqual([]);
    });

    it("fails a select with no label", async () => {
      await withControls("faq", "<select><option>a</option></select>");
      expect((await audit()).some((f) => /faq.*select/.test(f))).toBe(true);
    });

    it("fails a page with no search button", async () => {
      await write(
        dist,
        htmlPath("faq"),
        page("faq", { controls: MENU_BUTTON }),
      );
      expect((await audit()).some((f) => /faq.*search/i.test(f))).toBe(true);
    });
  });

  describe("package-manager tabs", () => {
    // The entrance's keyframes stay, so only the tab rule is under test.
    const css = (rule) =>
      write(dist, "_astro/common.abcabc.css", `${rule}${ENTRANCE_CSS}`);

    it("fails a build with no tab rule", async () => {
      await css(".other{min-block-size:44px}");
      expect((await audit()).some((f) => /tab/i.test(f))).toBe(true);
    });

    it("fails a tab rule shorter than 44px, and passes 44px, 2.75rem and a longer one", async () => {
      await css(".tab>[role=tab]{min-block-size:43px}");
      expect((await audit()).some((f) => /tab.*43/i.test(f))).toBe(true);
      await css('.tab>[role="tab"]{min-height:44px}');
      expect(await audit()).toEqual([]);
      await css(".tab>[role=tab]{min-block-size:2.75rem}");
      expect(await audit()).toEqual([]);
      await css(".tab>[role=tab]{min-block-size:3rem}");
      expect(await audit()).toEqual([]);
    });

    it("fails a tab rule that sets no minimum height", async () => {
      await css(".tab>[role=tab]{padding:.275rem 1.25rem}");
      expect((await audit()).some((f) => /tab/i.test(f))).toBe(true);
    });
  });

  describe("404.html", () => {
    const notFound = (overrides) =>
      write(dist, "404.html", notFoundPage(overrides));

    it("fails a 404 with a canonical link to a page that does not exist", async () => {
      await notFound({
        head: '<link rel="canonical" href="https://northguild.dev/worktree/404/"/>',
      });
      expect((await audit()).some((f) => /404.*canonical/.test(f))).toBe(true);
    });

    it("fails a 404 carrying JSON-LD, a BreadcrumbList above all", async () => {
      await notFound({
        head: '<script type="application/ld+json">{"@type":"BreadcrumbList"}</script>',
      });
      expect((await audit()).some((f) => /404.*JSON-LD/.test(f))).toBe(true);
    });

    it("fails a 404 with no link to Getting Started", async () => {
      await notFound({ link: '<a href="/worktree/faq/">FAQ</a>' });
      expect((await audit()).some((f) => /404.*Getting Started/.test(f))).toBe(
        true,
      );
    });

    it("fails a 404 whose Getting Started link goes elsewhere", async () => {
      await notFound({ link: '<a href="/worktree/faq/">Getting Started</a>' });
      expect((await audit()).some((f) => /404.*Getting Started/.test(f))).toBe(
        true,
      );
    });

    it("fails a 404 with no search", async () => {
      await notFound({ controls: MENU_BUTTON });
      expect((await audit()).some((f) => /404.*search/i.test(f))).toBe(true);
    });
  });
});

// The preview's size comes from the file's own header: PNG spec §11.2.2 (IHDR) and ITU T.81 §B.2.2 (SOF), built above.
describe("imageSize", () => {
  it("reads a PNG's IHDR", () => {
    expect(imageSize(png(1200, 630))).toEqual({
      type: "image/png",
      width: 1200,
      height: 630,
    });
  });

  it("reads a JPEG's frame header after the segments and fill bytes before it", () => {
    expect(imageSize(jpeg(1200, 630))).toEqual({
      type: "image/jpeg",
      width: 1200,
      height: 630,
    });
  });

  it("does not take a JPEG's Huffman table (DHT, FFC4) for its frame", () => {
    const dht = [0xff, 0xc4, 0x00, 0x05, 0x00, 0x00, 0x00];
    const bytes = jpeg(1200, 630);
    const withTable = Buffer.concat([
      bytes.subarray(0, 2),
      Buffer.from(dht),
      bytes.subarray(2),
    ]);
    expect(imageSize(withTable)).toEqual({
      type: "image/jpeg",
      width: 1200,
      height: 630,
    });
  });

  it("is undefined for a PNG cut short before its size", () => {
    expect(imageSize(png(1200, 630).subarray(0, 20))).toBeUndefined();
  });

  it("is undefined for anything else", () => {
    expect(imageSize(Buffer.from("GIF89a and more bytes"))).toBeUndefined();
  });
});

// The oracle for a page's date (D11): `git log --follow -1`, as a UTC calendar date because Starlight renders
// the date in UTC. Each expected value is worked out by hand from the commit dates set here.
describe("followDate", () => {
  let repo;
  const git = (args, date) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      {
        cwd: repo,
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: date,
          GIT_COMMITTER_DATE: date,
        },
        encoding: "utf8",
      },
    );
  const commit = (message, date) => git(["commit", "-qm", message], date);

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "follow-date-"));
    git(["init", "-q"], "2026-01-05T10:00:00Z");
    await mkdir(join(repo, "old"));
    await writeFile(join(repo, "old/p.md"), "one\ntwo\nthree\nfour\n");
    git(["add", "."], "2026-01-05T10:00:00Z");
    commit("add", "2026-01-05T10:00:00Z");
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("is the commit date of an untouched file", () => {
    expect(followDate(repo, "old/p.md")).toBe("2026-01-05");
  });

  it("follows a rename: a later edit at the new path is the latest change", async () => {
    await mkdir(join(repo, "new"));
    git(["mv", "old/p.md", "new/p.md"], "2026-02-01T10:00:00Z");
    commit("move", "2026-02-01T10:00:00Z");
    await writeFile(join(repo, "new/p.md"), "one\ntwo\nthree\nfour\nfive\n");
    git(["add", "."], "2026-03-09T10:00:00Z");
    commit("edit", "2026-03-09T10:00:00Z");
    expect(followDate(repo, "new/p.md")).toBe("2026-03-09");
  });

  it("is the rename commit's date when nothing changed after a pure rename", async () => {
    // Q9: git itself lists a pure rename as the newest change to the new path, with or without --follow.
    await mkdir(join(repo, "new"));
    git(["mv", "old/p.md", "new/p.md"], "2026-02-01T10:00:00Z");
    commit("move", "2026-02-01T10:00:00Z");
    expect(followDate(repo, "new/p.md")).toBe("2026-02-01");
  });

  it("reports the UTC date, not the committer's local one", async () => {
    // 23:30 at UTC-05:00 on 5 March is 04:30 UTC on 6 March; %cs would say 03-05.
    await writeFile(join(repo, "old/p.md"), "one\nTWO\nthree\nfour\n");
    git(["add", "."], "2026-03-05T23:30:00-05:00");
    commit("late edit", "2026-03-05T23:30:00-05:00");
    expect(followDate(repo, "old/p.md")).toBe("2026-03-06");
  });
});

describe("sourcePathOf", () => {
  let content;
  beforeEach(async () => {
    content = await mkdtemp(join(tmpdir(), "content-"));
    await write(content, "index.mdx", "");
    await write(content, "faq.mdx", "");
    await write(content, "commands/index.mdx", "");
    await write(content, "commands/branch.mdx", "");
  });
  afterEach(async () => {
    await rm(content, { recursive: true, force: true });
  });

  it.each([
    ["", "index.mdx"],
    ["faq", "faq.mdx"],
    ["commands", "commands/index.mdx"],
    ["commands/branch", "commands/branch.mdx"],
  ])("maps the page %j to %s", (path, expected) => {
    expect(sourcePathOf(path, content)).toBe(expected);
  });

  it("returns undefined for a page with no source file", () => {
    expect(sourcePathOf("nowhere", content)).toBeUndefined();
  });
});

// Phase 13. The header's expected links come from D17 (the mark and "NorthGuild" to https://northguild.dev/, "worktree" to
// /worktree/) and from northguild.dev's Header.astro at ade22a5 (the GitHub and Discord hrefs, the new-tab wording). That a
// name contains the visible text is WCAG 2.2 SC 2.5.3; that a control has a name at all is SC 4.1.2.
describe("the theme control (#352)", () => {
  const withProvider = async (provider) => {
    await write(dist, htmlPath("faq"), page("faq", { provider }));
    return audit();
  };
  const withHeader = async (html, path = "faq") => {
    await write(dist, htmlPath(path), page(path, { header: html }));
    return audit();
  };

  it("passes a page with the gear, no theme select, and an inline provider", async () => {
    expect(await audit()).toEqual([]);
  });

  // #352 phase 5 (D9): the volume row's two controls are named for assistive technology, on every page that has the gear.
  describe("the volume row", () => {
    const withSettings = async (settings, path = "faq") => {
      await write(
        dist,
        htmlPath(path),
        page(path, { header: header({ settings }) }),
      );
      return audit();
    };

    it("fails a gear whose panel has no volume range", async () => {
      const failures = await withSettings(
        SETTINGS_BUTTON.replace(/<input type="range"[^>]*>/, ""),
      );
      expect(
        failures.some((f) => /faq.*0 range inputs named "Volume"/.test(f)),
      ).toBe(true);
    });

    it("fails a volume range with no name, or another name", async () => {
      for (const label of ["", ' aria-label="Level"']) {
        const failures = await withSettings(
          SETTINGS_BUTTON.replace(' aria-label="Volume"', label),
        );
        expect(
          failures.some((f) => /faq.*0 range inputs named "Volume"/.test(f)),
        ).toBe(true);
      }
    });

    it("fails a volume range that is not 1 to 11", async () => {
      const failures = await withSettings(
        SETTINGS_BUTTON.replace('max="11"', 'max="10"'),
      );
      expect(failures.some((f) => /faq.*range.*1 to 11/.test(f))).toBe(true);
    });

    it("fails a gear whose panel has no mute button", async () => {
      const failures = await withSettings(
        SETTINGS_BUTTON.replace(
          /<button type="button" id="settings-sound-mute".*?<\/button>/,
          "",
        ),
      );
      expect(failures.some((f) => /faq.*0 buttons named "Mute"/.test(f))).toBe(
        true,
      );
    });

    it("fails a mute button that is not a toggle (no aria-pressed)", async () => {
      const failures = await withSettings(
        SETTINGS_BUTTON.replace(' aria-pressed="false"', ""),
      );
      expect(
        failures.some((f) => /faq.*button "Mute".*aria-pressed/.test(f)),
      ).toBe(true);
    });

    it("fails the 404 on the same rule", async () => {
      await write(
        dist,
        "404.html",
        notFoundPage({
          controls: `${CONTROLS}`,
          header: header({
            settings: SETTINGS_BUTTON.replace(' aria-label="Volume"', ""),
          }),
        }),
      );
      expect(
        (await audit()).some((f) =>
          /404\.html.*0 range inputs named "Volume"/.test(f),
        ),
      ).toBe(true);
    });
  });

  // #352 phase 7 (D14, the plan's Done-when): the Aura controls are named "Aura" and "Aura track" and are in every page's
  // built HTML (the 404 too), hidden by CSS wherever `<html>` has no `data-aura`; the one inline script that sets
  // `data-aura` is on the landing and on no other page.
  describe("the aura controls", () => {
    const withSettings = async (settings, path = "faq") => {
      await write(
        dist,
        htmlPath(path),
        page(path, { header: header({ settings }) }),
      );
      return audit();
    };

    it("passes the markup the build renders, on the landing and elsewhere", async () => {
      expect(await audit()).toEqual([]);
    });

    it("fails a gear with no Aura switch", async () => {
      const failures = await withSettings(
        SETTINGS_BUTTON.replace(
          /<input type="checkbox" role="switch" id="settings-aura">/,
          "",
        ),
      );
      expect(failures.some((f) => /faq.*0 switches named "Aura"/.test(f))).toBe(
        true,
      );
    });

    it("fails an Aura switch with another name", async () => {
      const failures = await withSettings(
        SETTINGS_BUTTON.replace("<span>Aura</span>", "<span>Ambience</span>"),
      );
      expect(failures.some((f) => /faq.*0 switches named "Aura"/.test(f))).toBe(
        true,
      );
    });

    it("fails a gear with no Aura track group, or one with another name", async () => {
      for (const replacement of ["", ' aria-label="Track"']) {
        const failures = await withSettings(
          SETTINGS_BUTTON.replace(' aria-label="Aura track"', replacement),
        );
        expect(
          failures.some((f) =>
            /faq.*0 radio groups named "Aura track"/.test(f),
          ),
        ).toBe(true);
      }
    });

    it("fails an Aura track group that does not hold both tracks", async () => {
      const failures = await withSettings(
        SETTINGS_BUTTON.replace(' value="overhead"', ' value="deep"'),
      );
      expect(
        failures.some((f) => /faq.*"Aura track".*forest.*overhead/.test(f)),
      ).toBe(true);
    });

    it("fails the 404 on the same rule", async () => {
      await write(
        dist,
        "404.html",
        notFoundPage({
          controls: CONTROLS,
          header: header({
            settings: SETTINGS_BUTTON.replace(' aria-label="Aura track"', ""),
          }),
        }),
      );
      expect(
        (await audit()).some((f) =>
          /404\.html.*0 radio groups named "Aura track"/.test(f),
        ),
      ).toBe(true);
    });

    it("fails a landing without the data-aura script", async () => {
      await write(dist, "index.html", page("", { auraMark: "" }));
      expect((await audit()).some((f) => /root.*data-aura/.test(f))).toBe(true);
    });

    it("fails any other page that sets data-aura", async () => {
      await write(dist, htmlPath("faq"), page("faq", { body: AURA_MARK }));
      expect((await audit()).some((f) => /faq.*data-aura/.test(f))).toBe(true);
    });

    it("fails a build whose CSS does not hide the controls where there is no data-aura", async () => {
      await write(
        dist,
        "_astro/aura.abcabc.css",
        ".settings-aura{display:grid}",
      );
      expect(
        (await audit()).some((f) =>
          /no stylesheet hides the aura controls/.test(f),
        ),
      ).toBe(true);
    });
  });

  it("fails a page that still has a starlight-theme-select, in the body or the mobile menu", async () => {
    await write(
      dist,
      htmlPath("faq"),
      page("faq", {
        menu: `${MOBILE_MENU}<starlight-theme-select><select></select></starlight-theme-select>`,
      }),
    );
    expect(
      (await audit()).some((f) => /faq.*1 starlight-theme-select/.test(f)),
    ).toBe(true);
  });

  it("fails a header that holds a starlight-theme-select", async () => {
    const failures = await withHeader(
      header({
        settings: `${SETTINGS_BUTTON}<starlight-theme-select></starlight-theme-select>`,
      }),
    );
    expect(
      failures.some((f) => /faq.*header:.*starlight-theme-select/.test(f)),
    ).toBe(true);
  });

  it("fails the 404 on the same rules", async () => {
    await write(
      dist,
      "404.html",
      notFoundPage({
        controls: `${CONTROLS}<starlight-theme-select></starlight-theme-select>`,
      }),
    );
    expect(
      (await audit()).some((f) => /404\.html.*starlight-theme-select/.test(f)),
    ).toBe(true);
  });

  // The mobile menu has no copy of the gear (#352 D1): a second "Settings" button is a failure.
  it("fails a second button named Settings, as a copy in the mobile menu would be", async () => {
    await write(
      dist,
      htmlPath("faq"),
      page("faq", {
        menu: MOBILE_MENU.replace(
          "</div></div>",
          `</div>${SETTINGS_BUTTON.replace(/ id="[^"]*"/g, "")}</div>`,
        ),
      }),
    );
    expect(
      (await audit()).some((f) =>
        /faq.*2 buttons named "Settings" on the page/.test(f),
      ),
    ).toBe(true);
  });

  it("fails a page whose provider script is missing from the head", async () => {
    const failures = await withProvider("");
    expect(failures.some((f) => /faq.*theme provider/.test(f))).toBe(true);
  });

  it("fails a provider loaded as an external script rather than inline", async () => {
    const failures = await withProvider(
      '<script src="/worktree/_astro/provider.abcabc.js"></script>',
    );
    expect(failures.some((f) => /faq.*theme provider/.test(f))).toBe(true);
  });

  it("fails a provider that only appears in the body, after first paint", async () => {
    await write(
      dist,
      htmlPath("faq"),
      page("faq", { provider: "", body: THEME_PROVIDER }),
    );
    expect((await audit()).some((f) => /faq.*theme provider/.test(f))).toBe(
      true,
    );
  });

  // Shaped like Starlight 0.42.8's own ThemeProvider.astro:7-31: defines window.StarlightThemeProvider and updates a
  // <select> through picker.querySelector('select'). A build that lost the override has this.
  it("fails Starlight's own provider, which looks for a select", async () => {
    const failures = await withProvider(
      "<script>window.StarlightThemeProvider = (() => { const storedTheme = localStorage.getItem('starlight-theme'); return { updatePickers(theme) { document.querySelectorAll('starlight-theme-select').forEach((picker) => { const select = picker.querySelector('select'); if (select) select.value = theme; }); } }; })();</script>",
    );
    expect(failures.some((f) => /faq.*theme provider/.test(f))).toBe(true);
  });

  // D4: the key is Starlight's `starlight-theme`; another key would reset every returning visitor's choice.
  it("fails a provider that reads another storage key", async () => {
    const failures = await withProvider(
      THEME_PROVIDER.replace("'starlight-theme'", "'theme'"),
    );
    expect(failures.some((f) => /faq.*theme provider/.test(f))).toBe(true);
  });

  // Starlight's Page.astro may call `StarlightThemeProvider.updatePickers`, so the provider must still define it.
  it("fails a provider with no updatePickers", async () => {
    const failures = await withProvider(
      THEME_PROVIDER.replace("updatePickers() {}", ""),
    );
    expect(failures.some((f) => /faq.*theme provider/.test(f))).toBe(true);
  });

  it("fails the 404 when its provider is not inline in the head", async () => {
    await write(dist, "404.html", notFoundPage({ provider: "" }));
    expect(
      (await audit()).some((f) => /404\.html.*theme provider/.test(f)),
    ).toBe(true);
  });

  // The gear itself: the header holds exactly one button named Settings, with a popovertarget naming a [popover].
  it("fails a header with no gear", async () => {
    const failures = await withHeader(header({ settings: "" }));
    expect(
      failures.some((f) => /faq.*header: 0 buttons named "Settings"/.test(f)),
    ).toBe(true);
  });

  it("fails a header with two gears", async () => {
    const failures = await withHeader(
      header({ settings: SETTINGS_BUTTON + SETTINGS_BUTTON }),
    );
    expect(
      failures.some((f) => /faq.*header: 2 buttons named "Settings"/.test(f)),
    ).toBe(true);
  });

  it("fails a gear with no popovertarget", async () => {
    const failures = await withHeader(
      header({
        settings: SETTINGS_BUTTON.replace(' popovertarget="settings-pop"', ""),
      }),
    );
    expect(failures.some((f) => /faq.*header:.*no popovertarget/.test(f))).toBe(
      true,
    );
  });

  it("fails a gear whose popovertarget names nothing that is a popover", async () => {
    const failures = await withHeader(
      header({ settings: SETTINGS_BUTTON.replace(" popover ", " ") }),
    );
    expect(
      failures.some((f) => /faq.*header:.*names no \[popover\]/.test(f)),
    ).toBe(true);
  });

  it("fails a gear that is not named Settings", async () => {
    const failures = await withHeader(
      header({
        settings: SETTINGS_BUTTON.replace(
          'aria-label="Settings" title',
          'aria-label="Preferences" title',
        ),
      }),
    );
    expect(
      failures.some((f) => /faq.*header: 0 buttons named "Settings"/.test(f)),
    ).toBe(true);
  });

  // D1 and #398: Dox, the heart, GitHub, Discord, then the gear. The expected order is the plan's (and GMT's bar), not the build's.
  it("fails a header whose gear comes before GitHub", async () => {
    const failures = await withHeader(
      `<header class="header"><div class="brand">${NORTHGUILD_LINK}${PRODUCT_LINK}</div>${doxLink()}${SETTINGS_BUTTON}${HEART_LINK}${GITHUB_LINK}${DISCORD_LINK}</header>`,
    );
    expect(
      failures.some((f) =>
        /faq.*header:.*gear comes before the heart, GitHub or Discord/.test(f),
      ),
    ).toBe(true);
  });

  it("fails a header whose gear comes before Discord", async () => {
    const failures = await withHeader(
      `<header class="header"><div class="brand">${NORTHGUILD_LINK}${PRODUCT_LINK}</div>${doxLink()}${HEART_LINK}${GITHUB_LINK}${SETTINGS_BUTTON}${DISCORD_LINK}</header>`,
    );
    expect(
      failures.some((f) =>
        /faq.*header:.*gear comes before the heart, GitHub or Discord/.test(f),
      ),
    ).toBe(true);
  });

  it("fails a header whose gear comes before the heart", async () => {
    const failures = await withHeader(
      `<header class="header"><div class="brand">${NORTHGUILD_LINK}${PRODUCT_LINK}</div>${doxLink()}${SETTINGS_BUTTON}${HEART_LINK}${GITHUB_LINK}${DISCORD_LINK}</header>`,
    );
    expect(
      failures.some((f) =>
        /faq.*header:.*gear comes before the heart, GitHub or Discord/.test(f),
      ),
    ).toBe(true);
  });

  // #352 phase 12 (Baldur, PR #354): the gear shows at every width, so no ancestor of it may be the element Starlight hides
  // below md (`sl-hidden`, whose `md:sl-flex` brings it back). The expected result is the review's, not the build's.
  it("fails a gear inside an element hidden below md", async () => {
    const failures = await withHeader(
      header({
        settings: `<div class="sl-hidden md:sl-flex right-group">${SETTINGS_BUTTON}</div>`,
      }),
    );
    expect(
      failures.some((f) =>
        /faq.*header:.*gear is inside an element hidden below md/.test(f),
      ),
    ).toBe(true);
  });

  it("fails a gear inside an element hidden by display: none or the hidden attribute", async () => {
    for (const open of ['<div style="display: none">', "<div hidden>"]) {
      const failures = await withHeader(
        header({ settings: `${open}${SETTINGS_BUTTON}</div>` }),
      );
      expect(
        failures.some((f) =>
          /faq.*header:.*gear is inside an element hidden below md/.test(f),
        ),
      ).toBe(true);
    }
  });

  it("passes a gear in the header's right group beside the Dox, heart, GitHub and Discord links", async () => {
    const failures = await withHeader(
      `<header class="header"><div class="brand">${NORTHGUILD_LINK}${PRODUCT_LINK}</div><div class="sl-flex right-group"><div class="sl-flex social-icons">${doxLink()}${HEART_LINK}${GITHUB_LINK}${DISCORD_LINK}${SETTINGS_BUTTON}</div></div></header>`,
    );
    expect(failures.filter((f) => /gear is inside/.test(f))).toEqual([]);
  });

  // #352 phase 13 (review nit): the rule that hides the other chips below 50rem must leave the gear's wrapper out. The
  // expected result is the review's: a selector that also hid the gear would strand phones and the landing.
  describe("the rule that hides the right group's other chips", () => {
    const findings = async (css) => {
      await write(dist, "_astro/header.abcabc.css", css);
      return (await audit()).filter((f) => /chips/.test(f));
    };
    it("passes the build's rule", async () => {
      expect(await findings(HIDE_CHIPS_CSS)).toEqual([]);
    });
    it("fails a rule that hides every child of the group, the gear included", async () => {
      const failures = await findings(
        "@media (width<=49.9375rem){.social-icons:where(.astro-abc)>*{display:none}}",
      );
      expect(failures.some((f) => /does not exclude/.test(f))).toBe(true);
    });
    it("fails a build with no rule hiding the chips below 50rem", async () => {
      const failures = await findings(".social-icons{gap:1rem}");
      expect(failures.some((f) => /no rule hides/.test(f))).toBe(true);
    });
    // Reviewer note 4 (phase 13): the checks follow the rule's subject, so a rule about something else is not a finding.
    it("passes a rule whose subject is a deeper descendant of the group, not a direct child", async () => {
      expect(
        await findings(
          `${HIDE_CHIPS_CSS}.social-icons:where(.astro-abc) a>svg{display:none}`,
        ),
      ).toEqual([]);
    });
    it("does not count a descendant rule as the rule that hides the chips", async () => {
      const failures = await findings(".social-icons a>svg{display:none}");
      expect(failures.some((f) => /no rule hides/.test(f))).toBe(true);
    });
    it("passes a rule that hides something inside the gear's wrapper", async () => {
      expect(
        await findings(`${HIDE_CHIPS_CSS}.settings-control .x{display:none}`),
      ).toEqual([]);
    });
    it("fails a rule that hides the gear by name", async () => {
      const failures = await findings(
        `${HIDE_CHIPS_CSS}@media (width<=49.9375rem){.settings-toggle{display:none}}`,
      );
      expect(failures.some((f) => /hides the settings gear/.test(f))).toBe(
        true,
      );
    });
  });

  // #352 phase 13 (review nit): the panel's starting states are made true by an inline script after the controls.
  describe("the panel's starting-state script", () => {
    it("fails a page without it", async () => {
      await write(
        dist,
        htmlPath("faq"),
        page("faq", {
          header: header({
            settings: SETTINGS_BUTTON.replace(START_SCRIPT, ""),
          }),
        }),
      );
      expect(
        (await audit()).some((f) =>
          /faq.*no inline script sets the settings panel's starting states/.test(
            f,
          ),
        ),
      ).toBe(true);
    });
    it("fails a script that only reads the sound, not the theme", async () => {
      await write(
        dist,
        htmlPath("faq"),
        page("faq", {
          header: header({
            settings: SETTINGS_BUTTON.replace(
              'dark.checked=root.dataset.theme!=="light";',
              "",
            ),
          }),
        }),
      );
      expect(
        (await audit()).some((f) =>
          /faq.*no inline script sets the settings panel's starting states/.test(
            f,
          ),
        ),
      ).toBe(true);
    });
    it("fails a script that runs before the controls it sets", async () => {
      await write(
        dist,
        htmlPath("faq"),
        page("faq", {
          header: header({
            settings: START_SCRIPT + SETTINGS_BUTTON.replace(START_SCRIPT, ""),
          }),
        }),
      );
      expect(
        (await audit()).some((f) => /faq.*before the controls/.test(f)),
      ).toBe(true);
    });
    it("checks the 404 too", async () => {
      await write(
        dist,
        "404.html",
        notFoundPage({
          header: header({
            settings: SETTINGS_BUTTON.replace(START_SCRIPT, ""),
          }),
        }),
      );
      expect(
        (await audit()).some((f) => /404\.html.*no inline script sets/.test(f)),
      ).toBe(true);
    });
  });

  it("checks the gear on 404.html too", async () => {
    await write(
      dist,
      "404.html",
      notFoundPage({ header: header({ settings: "" }) }),
    );
    expect(
      (await audit()).some((f) =>
        /404\.html: header: 0 buttons named "Settings"/.test(f),
      ),
    ).toBe(true);
  });
});

// #398: the About page keeps the word "sponsor" out of every name on the page and in the header: ad blockers hide an element
// named `sponsor-*`. The expected rules are the owner's, not the build's.
describe("auditDist: the About page names nothing after sponsor (#398)", () => {
  const withBody = async (body) => {
    await write(dist, htmlPath("about"), page("about", { body }));
    return (await audit()).filter((f) => /about\/: about:/.test(f));
  };

  it("passes the build's page: the heading is support-us and the contents list links to it", async () => {
    expect(await withBody(ABOUT_BODY)).toEqual([]);
  });

  it.each([
    ["a class", '<section class="sponsor-panel"></section>'],
    ["an id", '<section id="sponsor-us"></section>'],
    ["a data attribute name", "<section data-sponsor></section>"],
    ["a data attribute value", '<section data-kind="sponsor"></section>'],
    [
      "an aria-labelledby target",
      '<section aria-labelledby="sponsor-title"></section>',
    ],
    ["a fragment link", '<a href="#sponsor-us">x</a>'],
  ])("fails %s that names an element after sponsor", async (_name, extra) => {
    const failures = await withBody(ABOUT_BODY + extra);
    expect(
      failures.some((f) => /names an element after "sponsor"/.test(f)),
    ).toBe(true);
  });

  it("lets the words stay: visible text, an aria-label, a title", async () => {
    expect(
      await withBody(
        ABOUT_BODY +
          '<a aria-label="Sponsor us" title="Sponsor us" href="https://opencollective.com/northguild">Sponsor NorthGuild</a>',
      ),
    ).toEqual([]);
  });

  it("fails a page with no support-us heading, no link to it, or a heading-id comment left behind", async () => {
    expect(
      (await withBody("<h2>Sponsor us</h2>")).some((f) =>
        /no <h2 id="support-us">/.test(f),
      ),
    ).toBe(true);
    expect(
      (await withBody('<h2 id="support-us">Sponsor us</h2>')).some((f) =>
        /no link to #support-us/.test(f),
      ),
    ).toBe(true);
    expect(
      (await withBody(`${ABOUT_BODY}<!-- heading-id: support-us -->`)).some(
        (f) => /heading-id comment/.test(f),
      ),
    ).toBe(true);
  });
});

describe("the product header", () => {
  const withHeader = async (html, path = "faq") => {
    await write(dist, htmlPath(path), page(path, { header: html }));
    return audit();
  };

  it("passes the header northguild.dev's design asks for", async () => {
    expect(await withHeader(HEADER)).toEqual([]);
  });

  it("fails a page with no header", async () => {
    const failures = await withHeader("");
    expect(failures.some((f) => /faq.*no <header>/.test(f))).toBe(true);
  });

  it("fails when the NorthGuild link is missing or goes anywhere but the apex", async () => {
    let failures = await withHeader(header({ northguild: "" }));
    expect(
      failures.some((f) => /0 links to https:\/\/northguild\.dev\//.test(f)),
    ).toBe(true);
    failures = await withHeader(
      header({
        northguild: NORTHGUILD_LINK.replace(
          'href="https://northguild.dev/"',
          'href="https://northguild.dev/gmt/"',
        ),
      }),
    );
    expect(
      failures.some((f) => /0 links to https:\/\/northguild\.dev\//.test(f)),
    ).toBe(true);
  });

  it('fails a NorthGuild link whose text is not "NorthGuild"', async () => {
    const failures = await withHeader(
      header({
        northguild: NORTHGUILD_LINK.replace("NorthGuild</span>", "Home</span>"),
      }),
    );
    expect(
      failures.some((f) => /reads "Home", expected "NorthGuild"/.test(f)),
    ).toBe(true);
  });

  it("fails when worktree does not link to the site's home, or its text differs", async () => {
    let failures = await withHeader(
      header({ product: '<a href="/worktree/faq/">worktree</a>' }),
    );
    expect(failures.some((f) => /0 links to \/worktree\//.test(f))).toBe(true);
    failures = await withHeader(
      header({ product: '<a href="/worktree/">docs</a>' }),
    );
    expect(
      failures.some((f) => /reads "docs", expected "worktree"/.test(f)),
    ).toBe(true);
  });

  it("fails a second link to the same place (two names for one target)", async () => {
    const failures = await withHeader(
      header({ product: `${PRODUCT_LINK}${PRODUCT_LINK}` }),
    );
    expect(failures.some((f) => /2 links to \/worktree\//.test(f))).toBe(true);
  });

  it("fails a link whose aria-label leaves out its visible text (WCAG 2.5.3)", async () => {
    const failures = await withHeader(
      header({
        product: '<a href="/worktree/" aria-label="Home page">worktree</a>',
      }),
    );
    expect(
      failures.some((f) =>
        /"worktree".*does not contain its visible text/.test(f),
      ),
    ).toBe(true);
  });

  it("accepts an aria-label that contains the visible text", async () => {
    expect(
      await withHeader(
        header({
          product:
            '<a href="/worktree/" aria-label="worktree docs home">worktree</a>',
        }),
      ),
    ).toEqual([]);
  });

  it("fails a community link missing, unnamed or without the new-tab wording", async () => {
    let failures = await withHeader(header({ github: "" }));
    expect(
      failures.some((f) =>
        /0 links to https:\/\/github\.com\/northguild\/worktree/.test(f),
      ),
    ).toBe(true);
    failures = await withHeader(
      header({
        discord:
          '<a target="_blank" rel="noopener" href="https://discord.gg/TdvQdP3t5a"><svg aria-hidden="true"></svg></a>',
      }),
    );
    expect(failures.some((f) => /Discord link is named ""/.test(f))).toBe(true);
    failures = await withHeader(
      header({ github: GITHUB_LINK.replace(" (opens in a new tab)", "") }),
    );
    expect(
      failures.some((f) => /GitHub link is named "worktree on GitHub"/.test(f)),
    ).toBe(true);
  });

  // #398: the heart is one same-tab link to the About page with one name and one tooltip.
  it("fails a heart that is missing, misnamed, untitled, in a new tab, or has a rel", async () => {
    const cases = [
      [{ heart: "" }, /0 links to \/worktree\/about\//],
      [
        { heart: heartLink({ label: "Sponsor NorthGuild" }) },
        /heart is named "Sponsor NorthGuild"/,
      ],
      [{ heart: heartLink({ label: null }) }, /heart is named ""/],
      [
        { heart: heartLink({ title: "Sponsor" }) },
        /heart's title is "Sponsor"/,
      ],
      [{ heart: heartLink({ title: null }) }, /heart's title is ""/],
      [
        { heart: heartLink({ extra: ' target="_blank"' }) },
        /heart has target="_blank"/,
      ],
      [
        { heart: heartLink({ extra: ' rel="noopener"' }) },
        /heart has rel="noopener"/,
      ],
    ];
    for (const [parts, rule] of cases) {
      const failures = await withHeader(header(parts));
      expect(
        failures.some((f) => rule.test(f)),
        String(rule),
      ).toBe(true);
    }
  });

  it("fails a heart whose class or id names it after sponsor", async () => {
    const failures = await withHeader(
      header({
        heart: heartLink().replace(
          'class="header-chip"',
          'class="header-chip sponsor-heart"',
        ),
      }),
    );
    expect(failures.some((f) => /"sponsor" in its class or id/.test(f))).toBe(
      true,
    );
  });

  it("holds aria-current=page on the heart on /about/ and nowhere else", async () => {
    const onAbout = await withHeader(
      header({ heart: heartLink({ current: true }) }),
      "about",
    );
    expect(onAbout.filter((f) => /about\/.*header:/.test(f))).toEqual([]);
    const missing = await withHeader(HEADER, "about");
    expect(
      missing.some((f) => /no aria-current="page" on \/about\//.test(f)),
    ).toBe(true);
    const stray = await withHeader(
      header({ heart: heartLink({ current: true }) }),
    );
    expect(
      stray.some((f) => /carries aria-current="page" off \/about\//.test(f)),
    ).toBe(true);
  });

  it("fails a community link that does not open in a new tab, or has no rel=noopener", async () => {
    let failures = await withHeader(
      header({
        github: community(GITHUB_HREF, "worktree on GitHub", 'rel="noopener"'),
      }),
    );
    expect(
      failures.some((f) => /GitHub link does not open in a new tab/.test(f)),
    ).toBe(true);
    failures = await withHeader(
      header({
        github: community(GITHUB_HREF, "worktree on GitHub", 'target="_blank"'),
      }),
    );
    expect(
      failures.some((f) => /GitHub link has no rel="noopener"/.test(f)),
    ).toBe(true);
  });

  // #352 D1: GitHub before Discord is the reading and keyboard order (the gear's own order is tested with the theme
  // control above). The expected order is the issue's: Dox, GitHub, Discord, gear.
  it("fails a header whose Discord link comes before the GitHub link", async () => {
    const failures = await withHeader(
      `<header class="header"><div class="brand">${NORTHGUILD_LINK}${PRODUCT_LINK}</div>${doxLink()}${HEART_LINK}${DISCORD_LINK}${GITHUB_LINK}${SETTINGS_BUTTON}</header>`,
    );
    expect(failures.some((f) => /faq.*header:.*GitHub.*Discord/.test(f))).toBe(
      true,
    );
  });

  // #398: the heart is first of the three icon links, before GitHub, after Dox.
  it("fails a header whose heart comes after the GitHub link", async () => {
    const failures = await withHeader(
      `<header class="header"><div class="brand">${NORTHGUILD_LINK}${PRODUCT_LINK}</div>${doxLink()}${GITHUB_LINK}${HEART_LINK}${DISCORD_LINK}${SETTINGS_BUTTON}</header>`,
    );
    expect(
      failures.some((f) =>
        /faq.*header:.*heart comes after the GitHub link/.test(f),
      ),
    ).toBe(true);
  });

  it("fails a header whose heart comes before the Dox link", async () => {
    const failures = await withHeader(
      `<header class="header"><div class="brand">${NORTHGUILD_LINK}${PRODUCT_LINK}</div>${HEART_LINK}${doxLink()}${GITHUB_LINK}${DISCORD_LINK}${SETTINGS_BUTTON}</header>`,
    );
    expect(
      failures.some((f) =>
        /faq.*header:.*Dox link comes after the heart/.test(f),
      ),
    ).toBe(true);
  });

  it("passes the build's header: Dox, heart, GitHub, Discord, gear", async () => {
    const failures = await withHeader(HEADER);
    expect(failures.filter((f) => /header:/.test(f))).toEqual([]);
  });

  it("checks 404.html's header too", async () => {
    await write(
      dist,
      "404.html",
      notFoundPage({ header: header({ northguild: "" }) }),
    );
    expect((await audit()).some((f) => /404\.html: header:/.test(f))).toBe(
      true,
    );
  });
});

// #309 phase 4. Expected values: the phase's Done-when. On every built page and the 404 the header has one link to
// /worktree/dox/ named "Chat with Dox", ahead of GitHub, Discord and the gear (gmt's Header.astro lists Dox, then GitHub and
// Discord, then settings); on /dox that link carries aria-current="page" and on no other page; where the page has a mobile menu, the
// menu has the same link before the social icons (gmt's MobileMenuFooter.astro). WCAG 2.2 SC 2.5.3 holds the name to
// the visible text (an icon has none, so the name is free), SC 1.4.1 is why the current page is told by an attribute.
describe("the Dox link (#309 phase 4)", () => {
  const withHeader = async (html, path = "faq") => {
    await write(dist, htmlPath(path), page(path, { header: html }));
    return audit();
  };

  it("passes the header and menu this phase builds, on every page, the 404 and /dox/", async () => {
    expect(await audit()).toEqual([]);
  });

  it("fails a header with no Dox link", async () => {
    const failures = await withHeader(header({ dox: "" }));
    expect(failures).toContain(
      "/faq/: header: 0 links to /worktree/dox/, expected exactly 1",
    );
  });

  it("fails a header with two Dox links", async () => {
    const failures = await withHeader(header({ dox: doxLink() + doxLink() }));
    expect(failures).toContain(
      "/faq/: header: 2 links to /worktree/dox/, expected exactly 1",
    );
  });

  it("fails a Dox link not named Chat with Dox", async () => {
    const failures = await withHeader(
      header({ dox: doxLink().replace("Chat with Dox", "Open chat") }),
    );
    expect(failures.some((f) => /faq.*header:.*Chat with Dox/.test(f))).toBe(
      true,
    );
  });

  it("fails a Dox link with no name at all", async () => {
    const failures = await withHeader(
      header({ dox: doxLink().replace(' aria-label="Chat with Dox"', "") }),
    );
    expect(failures.some((f) => /faq.*header:.*Chat with Dox/.test(f))).toBe(
      true,
    );
  });

  it("fails a Dox link that comes after the gear", async () => {
    const failures = await withHeader(
      header({ dox: "" }).replace("</header>", `${doxLink()}</header>`),
    );
    expect(
      failures.some((f) =>
        /faq.*header:.*Dox link.*GitHub or the gear/.test(f),
      ),
    ).toBe(true);
  });

  it("fails a Dox link that comes after GitHub, as the right group reads Dox first", async () => {
    const failures = await withHeader(
      `<header class="header"><div class="brand">${NORTHGUILD_LINK}${PRODUCT_LINK}</div>${GITHUB_LINK}${doxLink()}${DISCORD_LINK}${SETTINGS_BUTTON}</header>`,
    );
    expect(failures.some((f) => /faq.*header:.*Dox link/.test(f))).toBe(true);
  });

  it("fails a Dox link marked current off /dox/", async () => {
    const failures = await withHeader(header({ dox: doxLink(true) }));
    expect(
      failures.some((f) => /faq.*header:.*aria-current.*off \/dox\//.test(f)),
    ).toBe(true);
  });

  it("fails /dox/ when its Dox link is not marked current", async () => {
    await write(dist, "dox/index.html", doxPage({ header: header() }));
    expect(
      (await audit()).some((f) =>
        /^\/dox\/: header:.*aria-current="page"/.test(f),
      ),
    ).toBe(true);
  });

  it("fails the 404 with no Dox link", async () => {
    await write(
      dist,
      "404.html",
      notFoundPage({ header: header({ dox: "" }) }),
    );
    expect(
      (await audit()).some((f) => /404\.html: header:.*0 links/.test(f)),
    ).toBe(true);
  });

  it("fails the landing with no Dox link in its header", async () => {
    await write(
      dist,
      htmlPath(""),
      page("", { header: LANDING_HEADER.replace(doxLink(), "") }),
    );
    expect((await audit()).some((f) => /root.*header:.*0 links/.test(f))).toBe(
      true,
    );
  });

  describe("the mobile menu", () => {
    const withMenu = async (menu) => {
      await write(dist, htmlPath("faq"), page("faq", { menu }));
      return audit();
    };

    it("fails a menu with no Dox link", async () => {
      const failures = await withMenu(MOBILE_MENU.replace(doxLink(), ""));
      expect(failures).toContain(
        "/faq/: mobile menu: no link to /worktree/dox/",
      );
    });

    it("fails a menu whose Dox link is not named Chat with Dox", async () => {
      const failures = await withMenu(
        MOBILE_MENU.replace("Chat with Dox", "Dox"),
      );
      expect(
        failures.some((f) => /faq.*mobile menu:.*Chat with Dox/.test(f)),
      ).toBe(true);
    });

    it("fails a menu whose Dox link comes after the social icons", async () => {
      const failures = await withMenu(
        MOBILE_MENU.replace(doxLink(), "").replace(
          "</div></div>",
          `${doxLink()}</div></div>`,
        ),
      );
      expect(
        failures.some((f) =>
          /faq.*mobile menu:.*before the social icons/.test(f),
        ),
      ).toBe(true);
    });

    // Every page but the landing has a sidebar, so a menu the probe cannot find is a failure, not a page with nothing to
    // check: otherwise markup that stopped matching would skip the rule on all 29 and pass.
    it("fails a page with a sidebar that has no mobile menu", async () => {
      const failures = await withMenu("");
      expect(failures).toContain(
        "/faq/: mobile menu: no mobile-preferences element, expected one on a page with a sidebar",
      );
    });

    it("finds the menu by its class token wherever it sits in the class list", async () => {
      const failures = await withMenu(
        MOBILE_MENU.replace(doxLink(), "").replace(
          'class="mobile-preferences sl-flex"',
          'class="sl-flex mobile-preferences astro-oq7puzlo"',
        ),
      );
      expect(failures).toContain(
        "/faq/: mobile menu: no link to /worktree/dox/",
      );
    });

    it("does not ask for a menu on a page that has none (the landing, the 404, /dox/)", async () => {
      expect(await audit()).toEqual([]);
    });
  });
});

describe("decorative graphics", () => {
  const withBody = async (body) => {
    await write(dist, htmlPath("faq"), page("faq", { body }));
    return audit();
  };

  it("fails an svg that is neither hidden nor a named image", async () => {
    const failures = await withBody("<svg viewBox='0 0 1 1'></svg>");
    expect(
      failures.some((f) => /faq.*<svg> is neither aria-hidden/.test(f)),
    ).toBe(true);
  });

  it("accepts a hidden svg, a named image, and one inside a hidden span", async () => {
    expect(
      await withBody(
        '<svg aria-hidden="true"></svg><svg role="img" aria-label="Twig"></svg><span aria-hidden="true"><svg></svg></span>',
      ),
    ).toEqual([]);
  });

  // Starlight puts one aria-hidden anchor icon in every heading, so a long guide has dozens; the audit must not stop
  // looking after a fixed number of them (it once gave up after 20 and called the 21st icon unhidden).
  it("accepts a page with more than 20 headings, each with a hidden anchor icon", async () => {
    const heading = (n) =>
      `<h2 id="h${n}">Heading ${n}<a href="#h${n}"><span aria-hidden="true"><svg></svg></span></a></h2>`;
    const body = Array.from({ length: 45 }, (_, n) => heading(n)).join("");
    expect(await withBody(body)).toEqual([]);
  });

  it("still fails an unhidden svg after more than 20 hidden anchor icons", async () => {
    const hidden = '<span aria-hidden="true"><svg></svg></span>'.repeat(30);
    const failures = await withBody(`${hidden}<svg viewBox='0 0 1 1'></svg>`);
    expect(
      failures.some((f) => /faq.*<svg> is neither aria-hidden/.test(f)),
    ).toBe(true);
  });

  it("fails an image with role=img but no name", async () => {
    expect((await withBody('<svg role="img"></svg>')).length).toBeGreaterThan(
      0,
    );
  });

  it("checks the 404's graphic too", async () => {
    await write(
      dist,
      "404.html",
      notFoundPage({ heading: "<h1>fatal: no such branch</h1><svg></svg>" }),
    );
    expect((await audit()).some((f) => /404\.html.*<svg>/.test(f))).toBe(true);
  });
});

describe("the 404 speaks git", () => {
  it('fails a heading that is not a git error line ("fatal: ...")', async () => {
    await write(
      dist,
      "404.html",
      notFoundPage({ heading: "<h1>Page not found</h1>" }),
    );
    expect(
      (await audit()).some((f) => /404\.html.*git error line/.test(f)),
    ).toBe(true);
  });

  it("accepts a heading with markup inside it", async () => {
    await write(
      dist,
      "404.html",
      notFoundPage({
        heading: '<h1 id="_top">fatal: <span>no such branch</span></h1>',
      }),
    );
    expect(await audit()).toEqual([]);
  });
});

// "No cyan accent left" (D17). The five literals are those the vendored tokens give a --gmt-cyan* variable at ade22a5:
// tokens.css (dark) --gmt-cyan #22d3ee and --gmt-cyan-bright #67e8f9; tokens-light.css --gmt-cyan #0891b2,
// --gmt-cyan-bright #0e7490 and --gmt-cyan-ink #045268. The rest of each case is the rule written in the audit's header: a
// declaration naming cyan is a finding only when it is the cascade winner and something uses it.
describe("no cyan accent left", () => {
  const sheet = (css) => write(dist, "_astro/theme.abcabc.css", css);
  const used = (selector = "a") =>
    write(
      dist,
      "index.html",
      page("", { body: `<div class="${selector.replace(/^\./, "")}"></div>` }),
    );
  const findings = () => cyanFindings(dist);

  it("takes its literals from the vendored tokens", () => {
    expect([...cyanLiterals()].sort()).toEqual([
      "045268",
      "0891b2",
      "0e7490",
      "22d3ee",
      "67e8f9",
    ]);
  });

  it.each([
    ["var(--gmt-cyan)", true],
    ["var( --gmt-cyan-ink )", true],
    ["#22d3ee", true],
    ["#22D3EE", true],
    ["#22d3ee2e", true], // the same colour with an alpha byte, as a minifier writes rgba(34,211,238,.18)
    ["rgb(34 211 238 / 8%)", true],
    ["rgba(34, 211, 238, .18)", true],
    ["rgb(8,145,178)", true], // 0891b2
    ["color(from var(--gmt-cyan) srgb r g b / .2)", true],
    ["var(--gmt-spring)", false],
    ["#4ade80", false],
    ["#22d3e0", false],
    ["rgb(74 222 128)", false],
  ])("reads %s as cyan: %s", (value, expected) => {
    expect(namesCyan(value, cyanLiterals())).toBe(expected);
  });

  it("passes a build with no cyan", async () => {
    await sheet(
      "a{color:var(--gmt-spring-ink)}:root{--gmt-border:color(from var(--gmt-spring) srgb r g b/.18)}",
    );
    expect(await findings()).toEqual([]);
  });

  it("fails a rule the pages use that reads a cyan variable or a cyan literal", async () => {
    await sheet("a{color:var(--gmt-cyan)}");
    expect(await findings()).toHaveLength(1);
    await sheet("a{border-color:#22d3ee}");
    expect(await findings()).toHaveLength(1);
  });

  it("does not count the --gmt-cyan* definitions", async () => {
    await sheet(
      ":root{--gmt-cyan:#22d3ee;--gmt-cyan-bright:#67e8f9;--gmt-cyan-ink:var(--gmt-cyan)}[data-theme=light]{--gmt-cyan:#0891b2}",
    );
    expect(await findings()).toEqual([]);
  });

  it("does not count a vendored cyan value that a later declaration overrides", async () => {
    await sheet(
      "a{color:var(--gmt-hairline)}:root{--gmt-hairline:rgba(34,211,238,.18)}:root{--gmt-hairline:color-mix(in srgb,var(--gmt-spring) 18%,transparent)}",
    );
    expect(await findings()).toEqual([]);
  });

  it("counts a custom property a used rule reads, directly or through another", async () => {
    await sheet(
      "a{color:var(--b)}:root{--b:var(--a)}:root{--a:rgba(34,211,238,.18)}",
    );
    expect(await findings()).toHaveLength(1);
  });

  it("does not count a custom property nothing reads", async () => {
    await sheet(":root{--gmt-series-1-wash:rgba(34,211,238,.18)}");
    expect(await findings()).toEqual([]);
  });

  it("counts a light-theme cyan value when it comes after the :root override, not before it", async () => {
    // :root and [data-theme=light] have equal specificity, so the later one wins in the light theme.
    await sheet(
      "a{color:var(--x)}[data-theme=light]{--x:#0891b2}:root{--x:var(--gmt-spring)}",
    );
    expect(await findings()).toEqual([]);
    await sheet(
      "a{color:var(--x)}:root{--x:var(--gmt-spring)}[data-theme=light]{--x:#0891b2}",
    );
    expect(await findings()).toHaveLength(1);
  });

  it("ignores a rule for a class no page or script uses (the vendored widgets)", async () => {
    await sheet(".gmt-field{border-color:var(--gmt-cyan)}");
    expect(await findings()).toEqual([]);
    await used(".gmt-field");
    expect(await findings()).toHaveLength(1);
  });

  it("reads a class used only by a script as used", async () => {
    await sheet(".widget-xyz{color:#67e8f9}");
    expect(await findings()).toEqual([]);
    await write(dist, "_astro/page.abcabc.js", "el.className='widget-xyz';");
    expect(await findings()).toHaveLength(1);
  });

  it("counts a keyframe only when a used rule names it", async () => {
    await sheet("@keyframes ping{from{box-shadow:0 0 0 2px var(--gmt-cyan)}}");
    expect(await findings()).toEqual([]);
    await sheet(
      "@keyframes ping{from{box-shadow:0 0 0 2px var(--gmt-cyan)}}a{animation:ping 1s}",
    );
    expect(await findings()).toHaveLength(1);
  });

  it("looks inside at-rules and inline styles", async () => {
    await sheet("@media (min-width:50rem){a{color:var(--gmt-cyan)}}");
    expect(await findings()).toHaveLength(1);
    await sheet("");
    await write(
      dist,
      "index.html",
      page("", { body: '<p style="color:#22d3ee">x</p>' }),
    );
    expect(await findings()).toHaveLength(1);
  });

  it("fails cyan in the HTML text or in a script", async () => {
    await write(
      dist,
      "index.html",
      page("", {
        body: '<svg aria-hidden="true"><path stroke="#67e8f9"/></svg>',
      }),
    );
    expect((await findings()).some((f) => /HTML names cyan/.test(f))).toBe(
      true,
    );
    await write(dist, "index.html", page(""));
    await write(dist, "_astro/page.abcabc.js", "const c='var(--gmt-cyan)';");
    expect((await findings()).some((f) => /script names cyan/.test(f))).toBe(
      true,
    );
  });

  it("is part of the audit", async () => {
    await sheet("a{color:var(--gmt-cyan)}");
    expect((await audit()).some((f) => /uses cyan/.test(f))).toBe(true);
  });
});

// #352 phase 4 (D7). Expected value: no page, the 404 included, loads the sound engine up front, because the plan's
// Done-when says the engine is reached only by cue.ts's dynamic import().
describe("the sound engine", () => {
  const engineFailures = async () =>
    (await audit()).filter((f) => /sound engine/.test(f));

  it("passes the fixture, which names no engine chunk", async () => {
    expect(await engineFailures()).toEqual([]);
  });

  it("fails a page that loads the engine with a script tag", async () => {
    await rewrite("faq", (html) =>
      html.replace(
        "</head>",
        '<script type="module" src="/worktree/_astro/engine.jkljkl.js"></script></head>',
      ),
    );
    expect((await engineFailures()).some((f) => f.includes("/faq/"))).toBe(
      true,
    );
  });

  it("fails the 404 preloading the engine", async () => {
    await write(
      dist,
      "404.html",
      notFoundPage({
        head: '<link rel="modulepreload" href="/worktree/_astro/engine.jkljkl.js">',
      }),
    );
    expect((await engineFailures()).some((f) => f.startsWith("404.html"))).toBe(
      true,
    );
  });
});

// Phase 16 (D18). Expected values: the root alone loads the hero loader, no page (the 404 included) loads the effect up
// front, the loader is at most 2 KB gzipped and the loader's whole import tree at most 32 KB gzipped, and on the landing
// the still SVG and the canvas are hidden from assistive technology.
describe("the leaf-particle hero", () => {
  const LOADER_BUDGET = 2 * 1024;
  const EFFECT_BUDGET = 32 * 1024;
  const gzipBytes = (buffer) => gzipSync(buffer, { level: 9 }).length;
  // Random bytes do not compress, so a file of n of them is about n gzipped.
  const incompressible = (n) => randomBytes(n);
  const heroFailures = async () =>
    (await audit()).filter((f) => /hero|canvas/i.test(f));

  it("passes the fixture, whose loader is tiny and imports the effect dynamically", async () => {
    expect(await heroFailures()).toEqual([]);
  });

  it("fails a landing that does not load the hero loader", async () => {
    await write(dist, htmlPath(""), page("", { heroScript: "" }));
    expect((await heroFailures()).some((f) => /loader/.test(f))).toBe(true);
  });

  it.each([
    "faq",
    "commands/branch",
  ])("fails %s loading the hero loader", async (path) => {
    await rewrite(path, (html) =>
      html.replace("</head>", `${HERO_SCRIPT}</head>`),
    );
    const failures = await heroFailures();
    expect(
      failures.some(
        (f) => f.includes(`/${path}/`) && /only the landing/.test(f),
      ),
    ).toBe(true);
  });

  it("fails the 404 loading the hero loader", async () => {
    await write(dist, "404.html", notFoundPage({ head: HERO_SCRIPT }));
    expect(
      (await heroFailures()).some(
        (f) => f.startsWith("404.html") && /only the landing/.test(f),
      ),
    ).toBe(true);
  });

  it("fails a page that loads the effect chunk with a script tag", async () => {
    await rewrite("faq", (html) =>
      html.replace(
        "</head>",
        '<script type="module" src="/worktree/_astro/particles.jkljkl.js"></script></head>',
      ),
    );
    expect((await heroFailures()).some((f) => /effect up front/.test(f))).toBe(
      true,
    );
  });

  it("fails the 404 preloading the effect chunk", async () => {
    await write(
      dist,
      "404.html",
      notFoundPage({
        head: '<link rel="modulepreload" href="/worktree/_astro/particles.jkljkl.js">',
      }),
    );
    expect(
      (await heroFailures()).some(
        (f) => f.startsWith("404.html") && /effect up front/.test(f),
      ),
    ).toBe(true);
  });

  it("fails a loader that imports the effect statically", async () => {
    await write(
      dist,
      "_astro/HeroLeaves.ghighi.js",
      'import"./particles.jkljkl.js";',
    );
    expect((await heroFailures()).some((f) => /effect up front/.test(f))).toBe(
      true,
    );
  });

  it("fails a loader with no dynamic import of the effect", async () => {
    await write(dist, "_astro/HeroLeaves.ghighi.js", "console.log(1);");
    expect(
      (await heroFailures()).some((f) => /no dynamic import/.test(f)),
    ).toBe(true);
  });

  it("fails a loader over 2 KB gzipped", async () => {
    await write(
      dist,
      "_astro/HeroLeaves.ghighi.js",
      Buffer.concat([
        Buffer.from('import("./particles.jkljkl.js");//'),
        incompressible(LOADER_BUDGET + 500),
      ]),
    );
    expect(
      (await heroFailures()).some((f) => /loader is \d+ B gzipped/.test(f)),
    ).toBe(true);
  });

  it("counts the loader's own static imports against its 2 KB", async () => {
    await write(
      dist,
      "_astro/HeroLeaves.ghighi.js",
      'import{t as e}from"./preload-helper.pqrpqr.js";e(()=>import(`./particles.jkljkl.js`),[]);',
    );
    await write(
      dist,
      "_astro/preload-helper.pqrpqr.js",
      incompressible(LOADER_BUDGET + 500),
    );
    expect(
      (await heroFailures()).some((f) => /loader is \d+ B gzipped/.test(f)),
    ).toBe(true);
  });

  it("reads the bundler's wrapped dynamic import, quoted with backticks, as the loader's import of the effect", async () => {
    await write(
      dist,
      "_astro/HeroLeaves.ghighi.js",
      'import{t as e}from"./preload-helper.pqrpqr.js";e(()=>import(`./particles.jkljkl.js`),[]);',
    );
    await write(dist, "_astro/preload-helper.pqrpqr.js", "export const t = 1;");
    expect(await heroFailures()).toEqual([]);
  });

  it("fails an effect over 32 KB gzipped", async () => {
    await write(
      dist,
      "_astro/particles.jkljkl.js",
      incompressible(EFFECT_BUDGET + 2000),
    );
    expect(
      (await heroFailures()).some((f) => /effect and what it imports/.test(f)),
    ).toBe(true);
  });

  it("accepts an effect under 32 KB gzipped", async () => {
    const body = incompressible(20 * 1024);
    expect(gzipBytes(body)).toBeLessThan(EFFECT_BUDGET);
    await write(dist, "_astro/particles.jkljkl.js", body);
    expect(await heroFailures()).toEqual([]);
  });

  it("counts what the effect imports against the same 32 KB", async () => {
    // Each file is well under the budget; together they are over it: the budget is for "everything it imports, together".
    await write(
      dist,
      "_astro/particles.jkljkl.js",
      Buffer.concat([
        Buffer.from('import"./ogl.mnomno.js";//'),
        incompressible(20 * 1024),
      ]),
    );
    await write(dist, "_astro/ogl.mnomno.js", incompressible(20 * 1024));
    expect(
      (await heroFailures()).some((f) => /effect and what it imports/.test(f)),
    ).toBe(true);
  });

  it("fails a landing whose canvas is not hidden from assistive technology", async () => {
    await write(
      dist,
      htmlPath(""),
      page("", {
        heroArt: HERO_ART.replace(
          'data-hero-canvas aria-hidden="true"',
          "data-hero-canvas",
        ),
      }),
    );
    expect(
      (await heroFailures()).some((f) => /canvas is not aria-hidden/.test(f)),
    ).toBe(true);
  });

  it("fails a landing whose still SVG is not hidden from assistive technology", async () => {
    await write(
      dist,
      htmlPath(""),
      page("", {
        heroArt: HERO_ART.replace(
          'class="hero-still" aria-hidden="true"',
          'class="hero-still"',
        ),
      }),
    );
    expect(
      (await heroFailures()).some((f) =>
        /still SVG is not aria-hidden/.test(f),
      ),
    ).toBe(true);
  });

  it("fails a landing with no still SVG, and one with no canvas", async () => {
    await write(
      dist,
      htmlPath(""),
      page("", { heroArt: HERO_ART.replace(/<svg.*?<\/svg>/, "") }),
    );
    expect(
      (await heroFailures()).some((f) => /0 hero still SVGs/.test(f)),
    ).toBe(true);
    await write(
      dist,
      htmlPath(""),
      page("", { heroArt: HERO_ART.replace(/<canvas.*?<\/canvas>/, "") }),
    );
    expect((await heroFailures()).some((f) => /0 <canvas>/.test(f))).toBe(true);
  });

  it("fails another page that carries the hero's art box", async () => {
    await rewrite("faq", (html) =>
      html.replace("</body>", `${HERO_ART}</body>`),
    );
    expect((await heroFailures()).some((f) => /only the landing/.test(f))).toBe(
      true,
    );
  });
});

// #266 phase 3, D6-D9. The expected rules are the user's of 2026-11-06 (plan §3 D6-D9 and §8 items 5-8): the entrance is
// on the landing's header only, the internal-arrival check is an inline script in that header, the motion is inside
// the reduced-motion no-preference query, and nothing is ever held at opacity 0 outside a keyframe.
describe("the landing header's entrance (#266)", () => {
  const css = (rules) =>
    write(
      dist,
      "_astro/common.abcabc.css",
      `.tab>[role=tab]{display:flex;min-block-size:44px}${rules}`,
    );
  const withLandingHeader = async (landingHeader) => {
    await write(dist, "index.html", page("", { header: landingHeader }));
    return audit();
  };

  it("passes the landing's marker and inline script, and the keyframes under the query", async () => {
    expect(await audit()).toEqual([]);
  });

  it("fails a landing whose header has no entrance marker", async () => {
    const failures = await withLandingHeader(
      LANDING_HEADER.replace(" data-landing-entrance", ""),
    );
    expect(failures.some((f) => /\(root\).*entrance marker/.test(f))).toBe(
      true,
    );
  });

  it("fails an inner page whose header carries the entrance marker", async () => {
    await write(dist, htmlPath("faq"), page("faq", { header: LANDING_HEADER }));
    expect(
      (await audit()).some((f) => /faq.*entrance marker.*landing/.test(f)),
    ).toBe(true);
  });

  it("fails the 404 when its header carries the entrance marker", async () => {
    await write(dist, "404.html", notFoundPage({ header: LANDING_HEADER }));
    expect(
      (await audit()).some((f) => /404\.html.*entrance marker/.test(f)),
    ).toBe(true);
  });

  it("fails a landing whose header has no internal-arrival script", async () => {
    const failures = await withLandingHeader(
      LANDING_HEADER.replace(ENTRANCE_SCRIPT, ""),
    );
    expect(
      failures.some((f) => /\(root\).*internal-arrival script/.test(f)),
    ).toBe(true);
  });

  it("fails a landing whose internal-arrival script is not inline", async () => {
    const failures = await withLandingHeader(
      LANDING_HEADER.replace(
        ENTRANCE_SCRIPT,
        '<script type="module" src="/worktree/_astro/entrance.js"></script>',
      ),
    );
    expect(
      failures.some((f) => /\(root\).*internal-arrival script/.test(f)),
    ).toBe(true);
  });

  it("fails a landing whose inline script is outside the header", async () => {
    await withLandingHeader(LANDING_HEADER.replace(ENTRANCE_SCRIPT, ""));
    await rewrite("", (html) => html.replace("<h1>", `${ENTRANCE_SCRIPT}<h1>`));
    expect(
      (await audit()).some((f) => /\(root\).*internal-arrival script/.test(f)),
    ).toBe(true);
  });

  it("fails entrance keyframes outside the no-preference query", async () => {
    await css(
      "@keyframes header-entrance-fade{from{opacity:0}}@keyframes header-entrance-ink{from{color:#888}}",
    );
    const failures = await audit();
    expect(
      failures.some((f) =>
        /header-entrance-fade.*prefers-reduced-motion/.test(f),
      ),
    ).toBe(true);
  });

  it("fails entrance keyframes under the reduce query", async () => {
    await css(
      "@media (prefers-reduced-motion:reduce){@keyframes header-entrance-fade{from{opacity:0}}@keyframes header-entrance-ink{from{color:#888}}}",
    );
    expect(
      (await audit()).some((f) =>
        /header-entrance-fade.*prefers-reduced-motion/.test(f),
      ),
    ).toBe(true);
  });

  it("fails an animation of the entrance applied outside the query", async () => {
    await css(
      `${ENTRANCE_CSS}.header .settings-toggle{animation:header-entrance-ink .5s backwards}`,
    );
    expect(
      (await audit()).some((f) =>
        /\.settings-toggle.*header-entrance-ink.*prefers-reduced-motion/.test(
          f,
        ),
      ),
    ).toBe(true);
  });

  it("fails a build with no entrance keyframes at all", async () => {
    await css("");
    expect(
      (await audit()).some((f) => /no header-entrance-\* keyframes/.test(f)),
    ).toBe(true);
  });

  it.each([
    [".header .title-wrapper{opacity:0}"],
    ["header .settings-toggle{opacity:0%}"],
    [".header a.dox-link{opacity:0}"],
    ["@media (min-width:50rem){.header-chip{opacity:0!important}}"],
    [
      "@media (prefers-reduced-motion:no-preference){.header[data-landing-entrance] site-search button{opacity:0}}",
    ],
  ])("fails a rule that gives a header item opacity 0: %s", async (rule) => {
    await css(`${ENTRANCE_CSS}${rule}`);
    expect((await audit()).some((f) => /opacity: 0/.test(f))).toBe(true);
  });

  // The user, 2026-11-06: the shield and the "NorthGuild" wordmark stay static; only "/ worktree vX.Y.Z" fades.
  // The reviewer's finding: `site-search button` would also fade the dialog's buttons each time it opens.
  it.each([
    ["the wordmark", ".brand>.wordmark"],
    ["the title wrapper", ".title-wrapper"],
    ["the heart, GitHub and Discord", "a.header-chip"],
    ["every button in the search component", "site-search button"],
    ["the search dialog's buttons", "site-search>dialog button"],
  ])("fails an entrance fade on %s", async (_name, target) => {
    await css(
      `${ENTRANCE_CSS}@media (prefers-reduced-motion:no-preference){${GATE} ${target}{animation:header-entrance-fade .6s backwards}}`,
    );
    expect(
      (await audit()).some((f) => /fades (the wordmark|more than)/.test(f)),
    ).toBe(true);
  });

  it("fails an entrance rule not scoped to the landing marker or not gated by data-entrance-off", async () => {
    await css(
      `${ENTRANCE_CSS}@media (prefers-reduced-motion:no-preference){.brand>.slash{animation:header-entrance-fade .6s backwards}}`,
    );
    const failures = await audit();
    expect(
      failures.some((f) => /not scoped to \[data-landing-entrance\]/.test(f)),
    ).toBe(true);
    expect(
      failures.some((f) =>
        /not gated by :not\(\[data-entrance-off\]\)/.test(f),
      ),
    ).toBe(true);
  });

  it.each([
    "forwards",
    "both",
  ])("fails an entrance animation with the %s fill", async (fill) => {
    await css(
      `${ENTRANCE_CSS}@media (prefers-reduced-motion:no-preference){${GATE} a.header-chip{animation:header-entrance-ink .5s ${fill}}}`,
    );
    expect((await audit()).some((f) => /keeps an end state/.test(f))).toBe(
      true,
    );
  });

  // #352 D16 (the owner, 2026-11-19): the Dox link fades and takes the colour pass; the gear takes the colour pass and does
  // not fade; the pass paints Dox, heart, GitHub, Discord, gear in that order, once the Dox fade has ended; every chip starts grey.
  describe("the chips' fade and colour pass (#352, D16)", () => {
    const chips = (parts) =>
      css(
        ENTRANCE_CSS.replace(entranceChips(), "").replace(
          /}$/,
          `${entranceChips(parts)}}`,
        ),
      );

    it("passes the build's chips: Dox fades and is painted first, the gear is painted last and does not fade", async () => {
      await chips({});
      expect(await audit()).toEqual([]);
    });

    it("fails a Dox link with no fade", async () => {
      await chips({ dox: entranceInk(0) });
      expect(
        (await audit()).some((f) => /the Dox link has no fade/.test(f)),
      ).toBe(true);
    });

    it("fails a Dox link with no colour pass", async () => {
      await chips({ dox: ENTRANCE_FADE_DOX });
      expect(
        (await audit()).some((f) => /the Dox link has no colour pass/.test(f)),
      ).toBe(true);
    });

    it("fails a gear with a fade", async () => {
      await chips({ gear: `${ENTRANCE_FADE_DOX}, ${entranceInk(4)}` });
      expect(
        (await audit()).some((f) => /the settings gear has a fade/.test(f)),
      ).toBe(true);
    });

    it("fails a gear with no colour pass", async () => {
      await css(
        ENTRANCE_CSS.replace(
          `${GATE} .settings-toggle{animation:${entranceInk(4)}}`,
          "",
        ),
      );
      expect(
        (await audit()).some((f) =>
          /the settings gear has no colour pass/.test(f),
        ),
      ).toBe(true);
    });

    it("fails a heart with no colour pass of its own (#398)", async () => {
      await css(
        ENTRANCE_CSS.replace(
          `${GATE} a.header-chip:not(.dox-link){animation:${entranceInk(1)}}`,
          "",
        ),
      );
      expect(
        (await audit()).some((f) => /the heart has no colour pass/.test(f)),
      ).toBe(true);
    });

    it.each([
      ["the heart", { heart: entranceInk(0) }],
      ["GitHub", { github: entranceInk(1) }],
      ["Discord", { discord: entranceInk(2) }],
      ["the gear", { gear: entranceInk(1) }],
      ["Dox", { dox: `${ENTRANCE_FADE_DOX}, ${entranceInk(2)}` }],
    ])("fails a colour pass whose delays are out of order (%s)", async (_name, parts) => {
      await chips(parts);
      expect(
        (await audit()).some((f) =>
          /not in the order Dox < heart < GitHub < Discord < gear/.test(f),
        ),
      ).toBe(true);
    });

    it("fails equal delays, as one chip must not be painted with another", async () => {
      await chips({ discord: entranceInk(2) });
      expect(
        (await audit()).some((f) =>
          /not in the order Dox < heart < GitHub/.test(f),
        ),
      ).toBe(true);
    });

    it("reads the delays from the custom properties, so a changed --entrance-ink-step that reverses nothing still passes", async () => {
      await css(
        ENTRANCE_CSS.replace(
          "--entrance-ink-step:.15s",
          "--entrance-ink-step:.4s",
        ),
      );
      expect(await audit()).toEqual([]);
    });

    it("fails a zero --entrance-ink-step, which paints the heart, GitHub, Discord and the gear together", async () => {
      await css(
        ENTRANCE_CSS.replace(
          "--entrance-ink-step:.15s",
          "--entrance-ink-step:0s",
        ),
      );
      expect(
        (await audit()).some((f) =>
          /not in the order Dox < heart < GitHub/.test(f),
        ),
      ).toBe(true);
    });

    it("fails a colour pass that starts before the Dox fade has ended", async () => {
      // The fade ends at 0.6s + 0.6s = 1.2s; a pass starting at 1.0s overlaps it.
      await css(
        ENTRANCE_CSS.replace(
          "--entrance-ink-start:1.4s",
          "--entrance-ink-start:1s",
        ),
      );
      expect(
        (await audit()).some((f) =>
          /before the Dox fade ends at 1\.2s/.test(f),
        ),
      ).toBe(true);
    });

    it("fails keyframes that do not start from the grey", async () => {
      await css(
        ENTRANCE_CSS.replace(
          "from{color:var(--gmt-ice-dim)}",
          "from{color:#888}",
        ),
      );
      expect(
        (await audit()).some((f) =>
          /does not start from var\(--gmt-ice-dim\)/.test(f),
        ),
      ).toBe(true);
    });

    it("fails a chip's animation with no backwards fill, which would show it in the accent before the pass", async () => {
      await chips({ github: entranceInk(1).replace(" backwards", "") });
      expect(
        (await audit()).some((f) =>
          /GitHub is not grey from the first paint/.test(f),
        ),
      ).toBe(true);
    });
  });

  it("fails an entrance keyframe that animates anything but opacity, transform and color", async () => {
    await css(
      ENTRANCE_CSS.replace(
        "translateY(.75rem)}",
        "translateY(.75rem);filter:blur(2px)}",
      ),
    );
    expect((await audit()).some((f) => /animates filter/.test(f))).toBe(true);
  });

  it("allows opacity 0 on something that is not a header item, and in a keyframe", async () => {
    await css(`${ENTRANCE_CSS}.chat-hint{opacity:0}.header a{opacity:1}`);
    expect(await audit()).toEqual([]);
  });

  it("fails a header item holding opacity 0 in its style attribute", async () => {
    const failures = await withLandingHeader(
      LANDING_HEADER.replace(
        '<div class="brand">',
        '<div class="brand" style="opacity: 0">',
      ),
    );
    expect(failures.some((f) => /style.*opacity/.test(f))).toBe(true);
  });
});

// Expected values: plan #309 Phase 1, scope item 6 and "Done when": `/dox/` is `noindex`, in neither the sitemap nor
// `llms.txt`, has the `data-dox-shell` script and exactly one `astro-island`, the title `Dox · @northguild/worktree`, the
// header and named controls, no footer (scope item 4), and no other page loads Dox code. Each rule has a
// fixture that breaks it alone.
describe("the Dox page (#309)", () => {
  const doxFailures = async () =>
    (await audit()).filter((f) => f.startsWith("/dox/"));
  const withDox = async (overrides) => {
    await write(dist, "dox/index.html", doxPage(overrides));
    return doxFailures();
  };

  it("passes a /dox/ that meets every rule, and the 31 pages do not list it", async () => {
    expect(await audit()).toEqual([]);
  });

  it("fails a build with no /dox/", async () => {
    await rm(join(dist, "dox"), { recursive: true });
    expect(await doxFailures()).toEqual([
      "/dox/: dox/index.html is missing from the build",
    ]);
  });

  it.each([
    ["no robots meta", { robots: "" }],
    [
      "a robots meta that allows indexing",
      { robots: '<meta name="robots" content="index,follow"/>' },
    ],
  ])("fails %s", async (_name, overrides) => {
    expect((await withDox(overrides)).some((f) => /noindex/.test(f))).toBe(
      true,
    );
  });

  it("accepts noindex among other robots directives", async () => {
    expect(
      await withDox({
        robots: '<meta name="robots" content="noindex, nofollow"/>',
      }),
    ).toEqual([]);
  });

  it("fails a page without the script that sets data-dox-shell", async () => {
    expect(
      (await withDox({ shell: "" })).some((f) => /data-dox-shell/.test(f)),
    ).toBe(true);
  });

  it.each([
    ["none", "", 0],
    ["two", DOX_ISLAND + DOX_ISLAND, 2],
  ])("fails %s astro-island elements", async (_name, island, count) => {
    expect(await withDox({ island })).toContain(
      `/dox/: ${count} astro-island elements, expected exactly 1`,
    );
  });

  it.each([
    ["Dox"],
    ["Dox | @northguild/worktree"],
    ["Dox · @northguild/worktree · @northguild/worktree"],
  ])("fails the title %j", async (title) => {
    expect((await withDox({ title })).some((f) => /title is/.test(f))).toBe(
      true,
    );
  });

  it("fails a footer", async () => {
    expect(
      (await withDox({ extra: "<footer>Last updated</footer>" })).some((f) =>
        /footer/.test(f),
      ),
    ).toBe(true);
  });

  it("fails a page without the site header", async () => {
    expect(
      (await withDox({ header: "" })).some((f) => /no <header>/.test(f)),
    ).toBe(true);
  });

  it("fails a header that lost a link", async () => {
    const failures = await withDox({ header: header({ github: "" }) });
    expect(failures.some((f) => /header: .*github\.com/.test(f))).toBe(true);
  });

  it("fails a control with no accessible name", async () => {
    const failures = await withDox({
      controls: `${DOX_CONTROLS}<button type="button"><svg aria-hidden="true"></svg></button>`,
    });
    expect(failures.some((f) => /has no accessible name/.test(f))).toBe(true);
  });

  it("fails a page with no search button", async () => {
    const failures = await withDox({
      controls: `${MENU_BUTTON}`,
    });
    expect(failures.some((f) => /no search button/.test(f))).toBe(true);
  });

  it("fails a graphic that is neither hidden nor named", async () => {
    const failures = await withDox({ extra: '<svg viewBox="0 0 1 1"></svg>' });
    expect(failures.some((f) => /svg/i.test(f))).toBe(true);
  });

  it("fails an id that appears twice (the crystal's gradients are found by id)", async () => {
    const failures = await withDox({ extra: '<i id="a"></i><i id="a"></i>' });
    expect(failures.some((f) => /id "a" appears 2 times/.test(f))).toBe(true);
  });

  it("fails a sitemap that lists /dox/", async () => {
    await write(dist, "sitemap-0.xml", sitemap([...PATHS, "dox"]));
    expect(await doxFailures()).toContain(
      "/dox/: is listed in the sitemap; it is kept out",
    );
  });

  it("fails an llms.txt that lists /dox/", async () => {
    await write(
      dist,
      "llms.txt",
      `${llmsTxt(PATHS)}- [Dox](${url("dox")}): Chat.\n`,
    );
    expect(await doxFailures()).toContain(
      "/dox/: is listed in llms.txt; it is kept out",
    );
  });

  it.each([
    [
      "a script for the island's chunk",
      (html) =>
        html.replace(
          "</body>",
          '<script type="module" src="/worktree/_astro/DoxPage.mnomno.js"></script></body>',
        ),
    ],
    [
      "a modulepreload of the island's chunk",
      (html) =>
        html.replace(
          "</head>",
          '<link rel="modulepreload" href="/worktree/_astro/DoxPage.mnomno.js"/></head>',
        ),
    ],
    [
      "an island for the island's chunk",
      (html) => html.replace("</body>", `${DOX_ISLAND}</body>`),
    ],
    [
      "the stylesheet that carries the hive",
      (html) => html.replace("</head>", `${DOX_STYLESHEET}</head>`),
    ],
  ])("fails another page that loads Dox code through %s", async (_name, change) => {
    await rewrite("commands/branch", change);
    expect(await audit()).toContain(
      "/commands/branch/: loads Dox code; only /dox/ may",
    );
  });

  it("fails a page whose script imports the island's chunk statically", async () => {
    await write(dist, "_astro/page.abcabc.js", 'import"./DoxPage.mnomno.js";');
    expect(
      (await audit()).some((f) => /loads Dox code; only \/dox\/ may/.test(f)),
    ).toBe(true);
  });

  it("fails the 404 when it loads Dox code", async () => {
    const file = join(dist, "404.html");
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace(
        "</head>",
        `${DOX_STYLESHEET}</head>`,
      ),
    );
    expect(await audit()).toContain("404.html: loads Dox code; only /dox/ may");
  });
});
