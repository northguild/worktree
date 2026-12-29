/**
 * audit-dist.mjs
 *
 * Reads the built docs site (`docs/dist/`) and asserts the SEO requirements of plan §4.8. Exits 1 and lists every
 * failure when any rule breaks; exits 0 and says so when none does.
 *
 * Per page: a unique `<meta name="description">` of at most 155 characters; one `<link rel="canonical">` in the D3
 * form; Open Graph and Twitter tags; JSON-LD of the right types (`BreadcrumbList` only on a nested page, D10); and
 * no Dox code, which loads on `/dox/` alone (#309, below). Per site: a sitemap listing exactly the 31 URLs, a
 * `404.html`, a landing at the root (a heading and a "Get started" link to /getting-started/), and no `shuding/nextra` string anywhere.
 *
 * Also per page (phase 8): the "Last updated" date equals `git log --follow -1` for the page's source file (D11). It
 * applies to the 31 pages only; `404.html` is not one of them and has none. Phase 15 turns it around on the landing,
 * which has no footer: the root must carry no date. No page carries an "Edit page" link to GitHub (the user,
 * 2026-11-04, replacing phase 8's edit links; gmt's docs have none either); no page carries the project line the
 * footer once had (licence, CLI version, maintainers); and no page shows the northguild organisation's GitHub avatar,
 * the second logo the footer once carried beside the header's mark; no id appears twice on a page; and the landing has one
 * link action ("Get started"), one "Ask Dox" link to /dox/, and no section below the hero. Per site: `llms.txt`
 * (D13) is a llmstxt.org file listing the same 31 URLs, each with a title and the page's own description.
 *
 * Also (phase 9, accessibility): every button has an accessible name (an icon-only one needs an `aria-label`, an
 * `aria-labelledby` or a `title`), and a name that stands beside visible text contains it (WCAG 2.5.3); every
 * `<select>` is labelled; every page has the search button; the built CSS gives the package-manager tabs a minimum
 * height of at least 44px; and `404.html` has the site's search, a link to Getting Started, and no canonical link or
 * JSON-LD (it is not a page of the site, so it must not point at one). The search *input* is made by Pagefind in the
 * browser and is not in the HTML: its label is a real-browser check.
 *
 * Also (phase 13, the product header and the spring theme): every page's header has the two NorthGuild links of D17 (the
 * mark and "NorthGuild" to https://northguild.dev/, "worktree" to /worktree/), each named by its own visible text, and the
 * GitHub and Discord icon links, each opening in a new tab and saying so in its name, and the heart (#398) to the About page, in the same tab, named "About and sponsor"; every `<svg>` is either hidden from
 * assistive technology or named (a decorative graphic is never announced); `404.html` speaks git (`fatal: ...`); and no
 * cyan reaches a rule or file the site uses (see `cyanFindings`: the `--gmt-cyan*` variables and their literal colours
 * from the vendored tokens, in the built CSS, the HTML and the scripts).
 *
 * Also (phase 16, D18, the leaf-particle hero): the root alone loads the hero loader (the script of `HeroLeaves.astro`);
 * no page, the 404 included, loads the effect's chunks up front (a script, a modulepreload, or a static import: the
 * loader reaches them only through a dynamic `import()`); the loader is at most 2 KB gzipped and everything it imports,
 * together, at most 32 KB gzipped; and on the landing the still SVG and the canvas are `aria-hidden`, while no other page
 * carries the hero's markup.
 *
 * Also (#352 phase 4, D7, the sound engine): no page, the 404 included, loads the engine up front (a script, a
 * modulepreload, or a static import); `cue.ts`'s dynamic `import()` is the only way to it.
 *
 * Also (plan §9 Q3, the favicon): every page and the 404 link an icon (`rel="icon"`), with every icon link (`icon`,
 * `shortcut icon`, `apple-touch-icon`) naming a file in the build, a regular file and not a directory. The favicon 404'd on
 * every page until then, and nothing noticed. Every page's and the 404's `<title>` is its `og:title` and `og:site_name`
 * joined by GMT's ` · ` (the user, 2026-11-04, replacing Starlight's default ` | `), or its `og:title` alone where that
 * already names the site.
 *
 * Also (#286 phase 5, D6, D9, the share cards): `auditShare` runs on the 31 pages, the 404 and `/dox/`, one failure line per
 * rule. `og:image` is exactly `https://northguild.dev/worktree/og/<key>.png?v=<12 lowercase hex>`; the hash is the first 12
 * hex characters of the built file's SHA-256; the file is a PNG by its own header (a JPEG fails), 1200×630, at most 307,200
 * bytes (WhatsApp skips a preview over 300 KB); `og:image:type` is `image/png` and `og:image:width` and `:height` say
 * 1200 and 630; `twitter:image` is the `og:image`; there is exactly one `og:locale`, `en_US`; `og:image:alt` and
 * `twitter:image:alt` are present and neither is the page's title; and the card is the page's own (its path is its key,
 * `commands/branch` for `commands/branch/`), except the landing, the 404 and `/dox/`, which name `site`.
 *
 * Also (#352, the settings gear replaces the theme toggle): no page has a `starlight-theme-select`, the theme provider's
 * script (the override, not Starlight's) is inline in `<head>` so the theme is set before first paint, and each page's
 * `<header>` holds exactly one `<button>` named "Settings" with a `popovertarget` that names a `[popover]` on the page; the
 * page holds no second one (the mobile menu has no copy).
 *
 * Also (#352 phase 5, D9): the settings panel's volume row is named for assistive technology: one native range named
 * "Volume", 1 to 11, and one toggle button named "Mute" (`aria-pressed`), on every page and the 404.
 *
 * Also (#352 phase 7, D14): the aura's two controls, a switch named "Aura" and a radio group named "Aura track" holding
 * the tracks "forest" and "overhead", are in the built HTML of every page and the 404 (the same markup everywhere), and a
 * stylesheet hides them under `html:not([data-aura])`; the one inline script that sets `data-aura` is on the landing and on no
 * other page, so the controls show on the landing alone.
 *
 * Also (#352, D1): in every page's and the 404's `<header>` the right group reads Dox, the heart (#398), GitHub, Discord, then
 * the gear, and (phase 12) the gear is in no element hidden below `md` (`sl-hidden`, `hidden`, `display: none`): it shows at every width.
 * (Phase 13) In the built CSS, the rule that hides the right group's other chips below 50rem exists and excludes
 * `:not([data-settings-control])`, and no rule hides the gear; and every page's inline script after the controls sets Mute's
 * `aria-pressed` from `data-sound` and the Dark theme switch's `checked` from `data-theme`.
 *
 * Also (#266 phase 3, D6-D9, the landing header's entrance): the entrance marker (`data-landing-entrance`) is on the
 * landing's header and no other page's, and that header holds the internal-arrival script inline (no `src`); in the built
 * CSS the `header-entrance-*` keyframes, and every rule that animates them, sit under
 * `@media (prefers-reduced-motion: no-preference)` alone; and no rule outside a keyframe, and no `style` in the header,
 * gives a header item `opacity: 0`, so nothing waits hidden on a script. Every rule that animates an entrance keyframe is
 * scoped to `[data-landing-entrance]` and gated by `:not([data-entrance-off])`, with no `forwards` or `both` fill; the
 * keyframes animate only opacity, transform and color; and the fade never targets `.wordmark`, `.title-wrapper` or
 * `header-chip`, and on search only `site-search > button[data-open-modal]`. (#352, D16) The Dox link has a fade and a
 * colour pass, the settings gear a colour pass and no fade, the heart, GitHub and Discord a colour pass, the colour pass starts
 * after the Dox fade has ended, every chip starts from northguild.dev's grey (`--gmt-ice-dim`), and the passes' delays
 * rise in the order Dox < heart < GitHub < Discord < gear.
 *
 * Also (plan 287, D5): every file under `_astro/` has a hash of five or more characters in its name, because
 * `docs/deploy/_headers` serves that folder `immutable` for a year.
 *
 * Also (#309 phase 1, the Dox page): `/dox/` is not one of the 31 pages and gets rules of its own (`auditDox`). It is built
 * (`dox/index.html`), `noindex`, listed in neither the sitemap nor `llms.txt`, and shaped as D6 says: the inline script that
 * sets `data-dox-shell`, exactly one `astro-island`, `<title>` `Dox · @northguild/worktree`, the site header, named
 * controls, no footer (the page is the chat), every graphic hidden or named. No other page or the
 * 404 loads Dox code: the island's chunk, or the stylesheet that carries the hive.
 *
 * Also (#309 phase 4, D2, the links to /dox/): the chat is a page, and its entry points are plain links. On every page and
 * the 404 the `<header>` has one link to /worktree/dox/ named "Chat with Dox", first in the right group; it carries `aria-current="page"` on /dox/ and nowhere else; every page with a sidebar (the 31 but the
 * landing) has a mobile menu (`mobile-preferences`), and the menu has the same link before the social icons; and the landing
 * has one "Ask Dox" link to /worktree/dox/ and no "Ask Dox" button. The launcher, the bubble and the shortcut are gone,
 * so their rules are too; "Dox code on /dox/ alone" (`auditDox`) is what keeps the chat from loading elsewhere.
 *
 * Usage: node docs/scripts/audit-dist.mjs [distDir]   (default: docs/dist, after `pnpm docs:build`)
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { Temporal } from "@northguild/gmt";

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST = join(here, "../dist");
const ORIGIN = "https://northguild.dev/worktree/";
const MAX_DESCRIPTION = 155;
const CONTENT_DIR = join(here, "../src/content/docs");
const REPO_ROOT = join(here, "../..");
/** Starlight's "Edit page" link, or any link into GitHub's web editor: `https://github.com/<owner>/<repo>/edit/...`. */
const GITHUB_EDIT = /^https:\/\/github\.com\/[^/]+\/[^/]+\/edit\//;
const BASE_PATH = new URL(ORIGIN).pathname;

/**
 * The file in `dist` a site URL names: absolute under ORIGIN, or a path under the base (`/worktree/favicon.svg`).
 * Undefined for anything outside the site. The build is written without the base (stage:deploy adds it).
 */
function builtFileOf(href, dist) {
  // A static file server ignores a URL's query and fragment, so the file is the path alone.
  const bare = href.split(/[?#]/)[0];
  const path = bare.startsWith(ORIGIN)
    ? bare.slice(ORIGIN.length)
    : bare.startsWith(BASE_PATH)
      ? bare.slice(BASE_PATH.length)
      : undefined;
  return path === undefined || path === "" ? undefined : join(dist, path);
}

/** Whether a site URL names a regular file in `dist`: a directory (`/worktree/faq/`) is not one. */
function isBuiltFile(href, dist) {
  const file = href ? builtFileOf(href, dist) : undefined;
  if (file === undefined) return false;
  try {
    return statSync(file).isFile();
  } catch {
    return false; // ENOENT, or ENOTDIR for a path that runs through a file (`favicon.ico/x`)
  }
}

/**
 * An image's type and size from its own header, or undefined when it is neither a PNG nor a JPEG. PNG: the IHDR chunk's
 * width and height follow the 8-byte signature and the chunk's length and type (PNG spec §11.2.2). JPEG: the first
 * start-of-frame marker (SOF0-SOF15 but DHT, JPG and DAC) carries the height, then the width (ITU T.81 §B.2.2).
 */
export function imageSize(bytes) {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.every((b, i) => bytes[i] === b) && bytes.length >= 24)
    return {
      type: "image/png",
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
    };
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  for (let i = 2; i + 8 < bytes.length; ) {
    if (bytes[i] !== 0xff) return undefined;
    const marker = bytes[i + 1];
    if (marker === 0xff) {
      i += 1; // fill byte
      continue;
    }
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    )
      return {
        type: "image/jpeg",
        width: bytes.readUInt16BE(i + 7),
        height: bytes.readUInt16BE(i + 5),
      };
    i += 2 + bytes.readUInt16BE(i + 2);
  }
  return undefined;
}

/** The share card (#286): 1200×630, and WhatsApp skips a preview over 300 KB (307,200 bytes). */
const CARD_SIZE = { width: 1200, height: 630 };
const CARD_MAX_BYTES = 307_200;
/** `og:image`: the build's `/og/` route, a page's key (its route id, `/` kept), and the first 12 hex of the file's SHA-256. */
const CARD_URL = new RegExp(
  `^${ORIGIN.replaceAll(".", "\\.")}og/([a-z0-9][a-z0-9/-]*)\\.png\\?v=([0-9a-f]{12})$`,
);

/**
 * The share-card rules (#286 D6, D9) for one page's HTML, as failure rules without a page prefix. `key` is the card the
 * page must name: its path (`commands/branch`), or `site` for the landing, the 404 and `/dox/`. A page of the 31 reaches it
 * from `auditPage`, the 404 from `auditSite` and `/dox/` from `auditDox`, because those two have rule sets of their own.
 */
function auditShare(html, dist, key) {
  const failures = [];
  const fail = (rule) => failures.push(rule);
  const metas = tagsOf(html, "meta");
  const metaContent = (name, value) =>
    metas.find((m) => m[name] === value)?.content;

  const image = metaContent("property", "og:image");
  if (!image) fail("no og:image tag");
  else {
    const card = CARD_URL.exec(image);
    if (!card)
      fail(
        `og:image is ${image}, expected ${ORIGIN}og/<key>.png?v=<12 lowercase hex>`,
      );
    else if (card[1] !== key)
      fail(
        card[1] === "site"
          ? `og:image is the site card, expected the page's own (${ORIGIN}og/${key}.png)`
          : `og:image names the card ${card[1]}, expected ${key}`,
      );
    if (!isBuiltFile(image, dist))
      fail(`og:image ${image} is not a file in the build`);
    else {
      const bytes = readFileSync(builtFileOf(image, dist));
      const digest = createHash("sha256").update(bytes).digest("hex");
      if (card && card[2] !== digest.slice(0, 12))
        fail(
          `og:image ?v=${card[2]} is not the first 12 hex of the file's SHA-256 (${digest.slice(0, 12)})`,
        );
      const size = imageSize(bytes);
      if (size?.type !== "image/png")
        fail(`og:image ${image} is not a PNG (by its own header)`);
      else {
        if (size.width !== CARD_SIZE.width || size.height !== CARD_SIZE.height)
          fail(
            `og:image is ${size.width}×${size.height}, expected ${CARD_SIZE.width}×${CARD_SIZE.height}`,
          );
        if (bytes.length > CARD_MAX_BYTES)
          fail(
            `og:image is ${bytes.length} bytes, over the ${CARD_MAX_BYTES}-byte limit`,
          );
      }
    }
  }
  const type = metaContent("property", "og:image:type");
  if (type !== "image/png")
    fail(`og:image:type is ${type ?? "missing"}, expected image/png`);
  const width = metaContent("property", "og:image:width");
  const height = metaContent("property", "og:image:height");
  if (width !== String(CARD_SIZE.width) || height !== String(CARD_SIZE.height))
    fail(
      `og:image:width and og:image:height say ${width ?? "missing"}×${height ?? "missing"}, expected ${CARD_SIZE.width}×${CARD_SIZE.height}`,
    );

  const twitterImage = metaContent("name", "twitter:image");
  if (!twitterImage) fail("no twitter:image tag");
  else if (image && twitterImage !== image)
    fail(`twitter:image is ${twitterImage}, expected the og:image (${image})`);

  const locales = metas.filter((m) => m.property === "og:locale");
  if (locales.length !== 1)
    fail(`${locales.length} og:locale tags, expected exactly 1`);
  else if (locales[0].content !== "en_US")
    fail(`og:locale is ${locales[0].content}, expected en_US`);

  // The alt says what the card shows; the page's title (og:title, else <title>, as auditTitle reads it) is not that.
  const title = decode(
    metaContent("property", "og:title") ??
      html.match(/<title>([^<]*)<\/title>/)?.[1] ??
      "",
  );
  for (const [kind, name, tag] of [
    ["property", "og:image:alt", "og:image:alt"],
    ["name", "twitter:image:alt", "twitter:image:alt"],
  ]) {
    const alt = metaContent(kind, name);
    if (!alt) fail(`no ${tag} tag`);
    else if (title !== "" && decode(alt) === title)
      fail(
        `${tag} is the page's title ("${title}"), not a description of the card`,
      );
  }
  return failures;
}

/**
 * The title is the page's own (its `og:title`) and the site's (`og:site_name`), joined by GMT's middle dot ` · ` (the user,
 * 2026-11-04, replacing D9's ` | `); a page whose own title already names the site carries it alone, never twice (D9).
 * Starlight's default delimiter is the pipe, so a title built anywhere but Head.astro would bring it back; GMT's own 404
 * shows the drift (`404 | @northguild/gmt`). On a page a missing `og:title` or `og:site_name` is its own rule's failure;
 * the 404 has no such rule, so `reportMissing` reports it here.
 */
function auditTitle(html, { reportMissing = false } = {}) {
  const title = html.match(/<title>([^<]*)<\/title>/)?.[1];
  if (title === undefined) return ["no <title>"];
  const meta = (property) =>
    tagsOf(html, "meta").find((m) => m.property === property)?.content;
  const own = meta("og:title");
  const site = meta("og:site_name");
  if (!own || !site)
    return reportMissing
      ? ["the title cannot be checked: no og:title or og:site_name"]
      : [];
  const expected = own.includes(site) ? own : `${own} · ${site}`;
  return decode(title) === expected
    ? []
    : [`title is "${decode(title)}", expected "${expected}"`];
}

/** Every page and the 404 link an icon, and every icon link names a file in the build (plan §9 Q3). */
function auditIcons(html, dist) {
  const failures = [];
  const icons = tagsOf(html, "link").filter((l) =>
    (l.rel ?? "")
      .split(/\s+/)
      .some((t) => t === "icon" || t === "apple-touch-icon"),
  );
  if (!icons.some((l) => l.rel.split(/\s+/).includes("icon")))
    failures.push('no favicon (a <link rel="icon">)');
  for (const { rel, href } of icons) {
    if (!isBuiltFile(href, dist))
      failures.push(`${rel} ${href || "(no href)"} is not a file in the build`);
  }
  return failures;
}

const LLMS_TXT_URL = `${ORIGIN}llms.txt`;

/**
 * D8: each of the 31 pages links its llms.txt exactly once, as `rel="describedby" type="text/plain"` with the absolute
 * URL, and the file is in the build. The 404 is not a page of the site and carries none (auditNotFound).
 */
function auditDescribedBy(html, dist) {
  const links = tagsOf(html, "link").filter((l) =>
    (l.rel ?? "").split(/\s+/).includes("describedby"),
  );
  if (links.length !== 1)
    return [`${links.length} describedby links, expected exactly 1`];
  const [{ type, href }] = links;
  const failures = [];
  if (type !== "text/plain")
    failures.push(
      `describedby link has type ${type ?? "(none)"}, expected text/plain`,
    );
  if (href !== LLMS_TXT_URL)
    failures.push(
      `describedby link href is ${href ?? "(none)"}, expected ${LLMS_TXT_URL}`,
    );
  else if (!isBuiltFile(href, dist))
    failures.push(`describedby link ${href} is not a file in the build`);
  return failures;
}

/** The page's source file relative to the content directory, or undefined when none exists: `commands` is `commands/index.mdx`. */
export function sourcePathOf(path, contentDir = CONTENT_DIR) {
  const candidates =
    path === "" ? ["index.mdx"] : [`${path}.mdx`, `${path}/index.mdx`];
  return candidates.find((c) => existsSync(join(contentDir, c)));
}

/**
 * The date of the newest commit to `file` (relative to `repoRoot`) following renames, as a UTC calendar date. UTC
 * because Starlight renders its date in UTC (`timeZone: "UTC"` in its LastUpdated component); `%cs` would be the
 * committer's local date and can differ by a day. This is D11's oracle, independent of Starlight, which runs
 * `git log -1` without `--follow`.
 */
export function followDate(repoRoot, file) {
  const result = spawnSync(
    "git",
    ["log", "--follow", "-1", "--format=%ct", "--", file],
    { cwd: repoRoot, encoding: "utf8" },
  );
  const seconds = result.stdout?.trim();
  if (result.error || !/^\d+$/.test(seconds ?? ""))
    throw new Error(`no git history for ${file}`);
  return Temporal.Instant.fromEpochMilliseconds(Number(seconds) * 1000)
    .toZonedDateTimeISO("UTC")
    .toPlainDate()
    .toString();
}

const defaultExpectedDate = (path) => {
  const source = sourcePathOf(path);
  if (source === undefined) return undefined;
  return followDate(REPO_ROOT, `docs/src/content/docs/${source}`);
};

// The site-wide default description (§4.3's index row). Starlight falls back to it when a page has no `description:`
// frontmatter, so a page carrying it has lost its own (D9). The landing (D17) is the one page it belongs to: the
// index row is its own description, written out in its frontmatter, so the root alone may carry it.
export const SITE_DEFAULT_DESCRIPTION =
  "Docs for worktree, an open-source CLI that manages git worktrees: one per branch or issue, with env files copied and your editor opened.";

// The 31 pages: the About page (#398) and the 24 old routes at 2633f3a, the two #238 added (5c741ee) under D17 (2026-11-04), the Rex Sessions guide (#270) and the `rename` command page (#272) and the custom issue provider guide (#357) and the `claude-hook` command page (#279): /docs becomes the landing at the root,
// /docs/getting-started becomes /getting-started/, and every other /docs/<p> becomes /<p>/. Written out, not
// derived from the content collection, so a page added or lost by accident fails here.
export const PAGE_PATHS = Object.freeze([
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
]);

const pageUrl = (path) => (path === "" ? ORIGIN : `${ORIGIN}${path}/`);
const pageFile = (path) => (path === "" ? "index.html" : `${path}/index.html`);
const label = (path) => (path === "" ? "/ (root)" : `/${path}/`);

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
const decode = (text) =>
  text.replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ENTITIES[name]);

function attributes(tag) {
  const found = {};
  for (const [, name, value] of tag.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) {
    found[name] = value === undefined ? "" : decode(value);
  }
  return found;
}

/** Every `<meta>` / `<link>` / `<script>` opening tag in the document, as an attribute map. */
function tagsOf(html, name) {
  return [...html.matchAll(new RegExp(`<${name}\\s[^>]*>`, "g"))].map((m) =>
    attributes(m[0].slice(name.length + 1)),
  );
}

function expectedJsonLdTypes(path) {
  return path === ""
    ? ["SoftwareApplication", "WebSite", "Organization"]
    : ["SoftwareApplication", "BreadcrumbList"];
}

function jsonLdTypes(html) {
  const blocks = [
    ...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs),
  ];
  if (blocks.length === 0) return { error: "no JSON-LD block" };
  const types = [];
  for (const [, body] of blocks) {
    try {
      const data = JSON.parse(body);
      for (const node of data["@graph"] ?? [data]) types.push(node["@type"]);
    } catch {
      return { error: "JSON-LD is not valid JSON" };
    }
  }
  return { types };
}

const MIN_TAB_HEIGHT_PX = 44;
// A rem is the root font size, 16px unless the site changes it; the site does not.
const PX_PER_REM = 16;

// ---- Phase 13: the header's links, hidden decoration, and no cyan -----------------------------------------------------

// D17: the mark and "NorthGuild" are one link to the apex; "worktree" is a second link to this site's home.
const NORTHGUILD_HREF = "https://northguild.dev/";
const PRODUCT_HREF = "/worktree/";
// The community links of northguild.dev's Header.astro at ade22a5, GitHub going to this project's repository (#350),
// and the wording the header must use for a link that opens a new tab ("(opens in a new tab)", the same as northguild.dev).
const COMMUNITY_LINKS = Object.freeze([
  { href: "https://github.com/northguild/worktree", names: "GitHub" },
  { href: "https://discord.gg/TdvQdP3t5a", names: "Discord" },
]);
// #398: the heart is first of the three icon links and goes to this site's About page in the same tab. Its name and its
// tooltip are both "About and sponsor"; no class, id or data attribute of the header or the page carries that word.
const ABOUT_HREF = "/worktree/about/";
const ABOUT_NAME = "About and sponsor";
const NEW_TAB_WORDING = "(opens in a new tab)";
// The northguild organisation's GitHub avatar, at any size (phase 15: one logo, the header's).
const ORG_AVATAR = /^https:\/\/github\.com\/northguild\.png(\?|$)/;

// #309 D2: the chat is a page, reached by plain links named alike in the header and the mobile menu.
const DOX_HREF = "/worktree/dox/";
const DOX_LINK_NAME = "Chat with Dox";
// #352 D1: the settings gear, a native button that opens a native popover.
const SETTINGS_NAME = "Settings";
// #352 phase 5 (D9): the volume row's two controls.
const VOLUME_NAME = "Volume";
const MUTE_NAME = "Mute";
// #352 phase 7 (D14): the aura's switch and its track pair.
const AURA_NAME = "Aura";
const AURA_TRACK_NAME = "Aura track";

/** The page's `<header>` element, from its opening tag to its closing tag; "" when it has none. */
function headerOf(html) {
  const open = html.indexOf("<header");
  const close = html.indexOf("</header>");
  return open === -1 || close === -1 ? "" : html.slice(open, close);
}

/** What the sighted see of a link: its text without icons or screen-reader-only text. */
const linkVisibleText = (inner) => visibleLabel(inner);

const VOID_TAGS = new Set([
  "br",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "path",
  "rect",
  "circle",
  "source",
  "wbr",
]);

/**
 * Whether an element enclosing the character at `at` of `fragment` is hidden: the class token `sl-hidden`, a `hidden`
 * attribute, or an inline `display: none`. A stack of the open tags before `at`, which is enough for the built header.
 */
function hiddenAncestor(fragment, at) {
  const stack = [];
  for (const m of fragment
    .slice(0, at)
    .matchAll(/<(\/?)([a-zA-Z][\w-]*)\b([^>]*)>/g)) {
    const [whole, closing, tag, rawAttrs] = m;
    const name = tag.toLowerCase();
    if (closing) {
      const k = stack.findLastIndex((e) => e.name === name);
      if (k !== -1) stack.length = k;
    } else if (!VOID_TAGS.has(name) && !whole.endsWith("/>")) {
      stack.push({ name, attrs: attributes(rawAttrs) });
    }
  }
  return stack.some(({ attrs }) => {
    const classes = (attrs.class ?? "").split(/\s+/);
    return (
      classes.includes("sl-hidden") ||
      Object.hasOwn(attrs, "hidden") ||
      /display\s*:\s*none/.test(attrs.style ?? "")
    );
  });
}

/**
 * The header's links (WCAG 4.1.2 name, 2.5.3 label in name): the two NorthGuild links exist, resolve where D17 says and
 * are named by their own text; the community icons open in a new tab, say so, and carry `rel=noopener`.
 */
function auditHeader(html, where, { onDox = false, onAbout = false } = {}) {
  const failures = [];
  const fail = (rule) => failures.push(`${where}: header: ${rule}`);
  const header = headerOf(html);
  if (header === "") {
    fail("no <header> element");
    return failures;
  }
  const links = [...header.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(
    ([whole, rawAttrs, inner]) => ({
      at: header.indexOf(whole),
      attrs: attributes(rawAttrs),
      visible: linkVisibleText(inner),
      inner,
    }),
  );
  const named = (link) =>
    (link.attrs["aria-label"] ?? "").trim() || linkVisibleText(link.inner);

  const apex = links.filter((l) => l.attrs.href === NORTHGUILD_HREF);
  if (apex.length !== 1)
    fail(`${apex.length} links to ${NORTHGUILD_HREF}, expected exactly 1`);
  else if (apex[0].visible !== "NorthGuild")
    fail(
      `the link to ${NORTHGUILD_HREF} reads "${apex[0].visible}", expected "NorthGuild"`,
    );
  const product = links.filter((l) => l.attrs.href === PRODUCT_HREF);
  if (product.length !== 1)
    fail(`${product.length} links to ${PRODUCT_HREF}, expected exactly 1`);
  else if (product[0].visible !== "worktree")
    fail(
      `the link to ${PRODUCT_HREF} reads "${product[0].visible}", expected "worktree"`,
    );
  for (const link of [...apex, ...product]) {
    const name = named(link);
    if (name === "") fail(`link to ${link.attrs.href} has no accessible name`);
    else if (!name.toLowerCase().includes(link.visible.toLowerCase()))
      fail(
        `link "${link.visible}": its name "${name}" does not contain its visible text (WCAG 2.5.3)`,
      );
  }

  for (const { href, names } of COMMUNITY_LINKS) {
    const found = links.filter((l) => l.attrs.href === href);
    if (found.length !== 1) {
      fail(`${found.length} links to ${href}, expected exactly 1`);
      continue;
    }
    const [link] = found;
    const name = named(link);
    if (!name.includes(names) || !name.includes(NEW_TAB_WORDING))
      fail(
        `the ${names} link is named "${name}", expected it to say "${names}" and "${NEW_TAB_WORDING}"`,
      );
    if (link.attrs.target !== "_blank")
      fail(`the ${names} link does not open in a new tab (target="_blank")`);
    if (!/\bnoopener\b/.test(link.attrs.rel ?? ""))
      fail(`the ${names} link has no rel="noopener"`);
  }

  // #398: the heart is one link to the About page, in the same tab (no target, no rel), named and titled "About and sponsor",
  // and the current page on /about/ alone.
  const hearts = links.filter((l) => l.attrs.href === ABOUT_HREF);
  if (hearts.length !== 1)
    fail(
      `${hearts.length} links to ${ABOUT_HREF}, expected exactly 1 (the heart)`,
    );
  else {
    const [heart] = hearts;
    const name = named(heart);
    if (name !== ABOUT_NAME)
      fail(`the heart is named "${name}", expected "${ABOUT_NAME}"`);
    if ((heart.attrs.title ?? "") !== ABOUT_NAME)
      fail(
        `the heart's title is "${heart.attrs.title ?? ""}", expected "${ABOUT_NAME}"`,
      );
    if (heart.attrs.target !== undefined)
      fail(
        `the heart has target="${heart.attrs.target}", expected the same tab`,
      );
    if (heart.attrs.rel !== undefined)
      fail(
        `the heart has rel="${heart.attrs.rel}", expected none (a page of this site)`,
      );
    const current = heart.attrs["aria-current"];
    if (onAbout && current !== "page")
      fail(`the heart has no aria-current="page" on /about/`);
    if (!onAbout && current !== undefined)
      fail(`the heart carries aria-current="${current}" off /about/`);
  }
  for (const link of links)
    if (/sponsor/i.test(`${link.attrs.class ?? ""} ${link.attrs.id ?? ""}`))
      fail(
        `a header link has "sponsor" in its class or id (${link.attrs.href})`,
      );

  // #352, D1 and #398: the reading and keyboard order is Dox, the heart, GitHub, Discord, then the settings gear, last in
  // the right group.
  // The gear is the header's one `<button>` named "Settings"; it opens a native popover, so it needs a `popovertarget`,
  // and that must name a `[popover]` that is on the page.
  const githubAt = links.find(
    (l) => l.attrs.href === COMMUNITY_LINKS[0].href,
  )?.at;
  const discordAt = links.find(
    (l) => l.attrs.href === COMMUNITY_LINKS[1].href,
  )?.at;
  const heartAt = hearts[0]?.at;
  const gears = [...header.matchAll(/<button\b([^>]*)>/g)]
    .map((m) => ({ at: m.index, attrs: attributes(m[1]) }))
    .filter((b) => (b.attrs["aria-label"] ?? "").trim() === SETTINGS_NAME);
  if (/<starlight-theme-select\b/.test(header))
    fail(
      "the header holds a starlight-theme-select, expected the settings gear",
    );
  if (gears.length !== 1)
    fail(
      `${gears.length} buttons named "${SETTINGS_NAME}", expected exactly 1 (the gear)`,
    );
  else {
    const [gear] = gears;
    const target = gear.attrs.popovertarget;
    if (!target) fail(`the "${SETTINGS_NAME}" button has no popovertarget`);
    else if (
      !["div", "section", "aside", "dialog"].some((tag) =>
        tagsOf(html, tag).some(
          (t) => t.id === target && Object.hasOwn(t, "popover"),
        ),
      )
    )
      fail(
        `the "${SETTINGS_NAME}" button's popovertarget "${target}" names no [popover] on the page`,
      );
    if (
      (githubAt !== undefined && gear.at < githubAt) ||
      (discordAt !== undefined && gear.at < discordAt) ||
      (heartAt !== undefined && gear.at < heartAt)
    )
      fail(
        `the "${SETTINGS_NAME}" gear comes before the heart, GitHub or Discord, expected it last in the right group`,
      );
  }
  // #352 phase 12: the gear is the only control that shows below md, so none of its ancestors may be the element Starlight
  // hides there (`sl-hidden`, brought back by `md:sl-flex`), nor hidden by `hidden` or an inline `display: none`.
  if (gears.length === 1 && hiddenAncestor(header, gears[0].at))
    fail(
      `the "${SETTINGS_NAME}" gear is inside an element hidden below md, expected it in the bar at every width`,
    );
  // #309 phase 4, D2: Dox first in the right group, so ahead of the heart, GitHub, Discord and the gear.
  const doxLinks = links.filter((l) => l.attrs.href === DOX_HREF);
  if (doxLinks.length !== 1)
    fail(`${doxLinks.length} links to ${DOX_HREF}, expected exactly 1`);
  else {
    const [dox] = doxLinks;
    const name = named(dox);
    if (name !== DOX_LINK_NAME)
      fail(
        `the link to ${DOX_HREF} is named "${name}", expected "${DOX_LINK_NAME}"`,
      );
    if (
      (heartAt !== undefined && dox.at > heartAt) ||
      (githubAt !== undefined && dox.at > githubAt) ||
      (gears.length === 1 && dox.at > gears[0].at)
    )
      fail(
        "the Dox link comes after the heart, GitHub or the gear, expected it first in the right group",
      );
    const current = dox.attrs["aria-current"];
    if (onDox && current !== "page")
      fail(`the Dox link has no aria-current="page" on /dox/`);
    if (!onDox && current !== undefined)
      fail(`the Dox link carries aria-current="${current}" off /dox/`);
  }
  if (githubAt !== undefined && discordAt !== undefined && githubAt > discordAt)
    fail("the GitHub link comes after the Discord link, expected it before");
  if (heartAt !== undefined && githubAt !== undefined && heartAt > githubAt)
    fail("the heart comes after the GitHub link, expected it before");
  return failures;
}

/**
 * The mobile menu (Starlight's `mobile-preferences`, on the pages with a sidebar) repeats the Dox link before the social
 * icons, because below 50rem the header shows only the gear and Dox, the heart, GitHub and Discord are left to the menu (gmt's MobileMenuFooter.astro). Every one of
 * the 31 pages but the landing has a sidebar, so the caller says where a menu must be (`required`) and a page there with
 * none fails: a probe that stopped matching the build would otherwise skip the rule on every page and pass. The class is
 * matched as a token, not as the start of the attribute. The landing, the 404 and /dox/ have no menu to check.
 */
function auditMobileMenu(html, where, { required = false } = {}) {
  const failures = [];
  const fail = (rule) => failures.push(`${where}: mobile menu: ${rule}`);
  const start = html.search(
    /\bclass="(?:[^"]*\s)?mobile-preferences(?:\s[^"]*)?"/,
  );
  if (start === -1) {
    if (required)
      fail(
        "no mobile-preferences element, expected one on a page with a sidebar",
      );
    return failures;
  }
  const menu = html.slice(start);
  const link = [...menu.matchAll(/<a\b([^>]*)>/g)]
    .map((m) => ({ at: m.index, attrs: attributes(m[1]) }))
    .find((l) => l.attrs.href === DOX_HREF);
  if (link === undefined) {
    fail(`no link to ${DOX_HREF}`);
    return failures;
  }
  const name = (link.attrs["aria-label"] ?? "").trim();
  if (name !== DOX_LINK_NAME)
    fail(
      `the link to ${DOX_HREF} is named "${name}", expected "${DOX_LINK_NAME}"`,
    );
  const github = menu.indexOf(COMMUNITY_LINKS[0].href);
  const heart = menu.indexOf(`href="${ABOUT_HREF}"`);
  if (heart === -1)
    fail(`no link to ${ABOUT_HREF}, expected the heart in the menu`);
  else if (link.at > heart)
    fail(
      "the Dox link comes after the heart, expected it before the social icons",
    );
  if (github !== -1 && heart !== -1 && heart > github)
    fail(
      "the heart comes after GitHub in the menu, expected it first of the icons",
    );
  if (github !== -1 && link.at > github)
    fail(
      "the Dox link comes after the social icons, expected it before the social icons",
    );
  return failures;
}

/**
 * #398: the About page. Ad blockers hide an element named `sponsor-*`, so no tag on the page, header included, may carry
 * the word in a class, an id, a `data-*` attribute, an `aria-labelledby` or `aria-describedby` target or a `#fragment`
 * href. The words on the page and in aria-labels are not names and stay. "Sponsor us" keeps the id `support-us`, and the
 * contents list links to it.
 */
function auditAbout(html, where) {
  const failures = [];
  const fail = (rule) => failures.push(`${where}: about: ${rule}`);
  const body = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, "");
  for (const [tag] of body.matchAll(/<[a-zA-Z][^>]*>/g)) {
    const attrs = attributes(
      tag.replace(/^<[a-zA-Z][\w-]*/, "").replace(/\/?>$/, ""),
    );
    for (const [name, value] of Object.entries(attrs)) {
      const named =
        [
          "class",
          "id",
          "aria-labelledby",
          "aria-describedby",
          "aria-controls",
          "for",
        ].includes(name) ||
        name.startsWith("data-") ||
        (name === "href" && String(value).includes("#"));
      if (
        named &&
        /sponsor/i.test(
          `${name === "href" ? String(value).split("#")[1] : value}`,
        )
      )
        fail(
          `${name}="${value}" names an element after "sponsor", expected a name like support-us`,
        );
      if (named && name.startsWith("data-") && /sponsor/i.test(name))
        fail(`the attribute ${name} names an element after "sponsor"`);
    }
  }
  const heading = tagsOf(html, "h2").find((t) => t.id === "support-us");
  if (heading === undefined)
    fail('no <h2 id="support-us"> for the "Sponsor us" section');
  if (!html.includes('href="#support-us"'))
    fail("the contents list has no link to #support-us");
  if (/heading-id/.test(html))
    fail("the heading-id comment is still on the page");
  return failures;
}

/** Every `<svg>` is hidden from assistive technology, or is an image with a name: decoration is never announced. */
function auditSvgs(page, where) {
  const failures = [];
  // A graphic inside an element that is itself aria-hidden (Starlight's heading anchor icons) is hidden with it.
  let html = page;
  for (const element of ["span", "div"])
    html = withoutElements(
      html,
      element,
      new RegExp(`<${element}\\b[^>]*aria-hidden="true"[^>]*>`),
    );
  for (const [open] of html.matchAll(/<svg\b[^>]*>/g)) {
    const attrs = attributes(open.slice(4, -1));
    const hidden = attrs["aria-hidden"] === "true";
    const named =
      attrs.role === "img" &&
      ((attrs["aria-label"] ?? "").trim() !== "" ||
        (attrs["aria-labelledby"] ?? "").trim() !== "");
    if (!hidden && !named)
      failures.push(
        `${where}: <svg> is neither aria-hidden="true" nor a named role="img" (${open.slice(0, 60)})`,
      );
  }
  return failures;
}

// ---- no cyan ------------------------------------------------------------------------------------------------------

const VENDORED_DIR = join(here, "../src/styles/northguild");

/** The literal colours of the vendored `--gmt-cyan*` definitions (`22d3ee`, `67e8f9`, ...), lowercase, no `#`. */
export function cyanLiterals(dir = VENDORED_DIR) {
  const literals = new Set();
  for (const file of ["tokens.css", "tokens-light.css"]) {
    const css = readFileSync(join(dir, file), "utf8");
    for (const [, hex] of css.matchAll(
      /--gmt-cyan[\w-]*\s*:\s*#([0-9a-fA-F]{6})\b/g,
    ))
      literals.add(hex.toLowerCase());
  }
  return literals;
}

/** Whether a declaration value names cyan: a `var(--gmt-cyan...)`, or one of `literals` as hex (with or without alpha) or as rgb(). */
export function namesCyan(value, literals) {
  if (/var\(\s*--gmt-cyan/.test(value)) return true;
  const lower = value.toLowerCase();
  for (const hex of literals) {
    if (new RegExp(`#${hex}(?![0-9a-f]{3})`).test(lower)) return true;
    const [r, g, b] = [0, 2, 4].map((k) =>
      Number.parseInt(hex.slice(k, k + 2), 16),
    );
    if (new RegExp(`rgba?\\(\\s*${r}[\\s,]+${g}[\\s,]+${b}\\b`).test(lower))
      return true;
  }
  return false;
}

/** The index of the `}` closing the block that opens at `open`, skipping strings. */
function closingBrace(css, open) {
  let depth = 0;
  let quote = "";
  for (let i = open; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return i;
  }
  return css.length;
}

/** Splits at `separator` outside parentheses and quotes. */
function splitOutside(text, separator) {
  const parts = [];
  let depth = 0;
  let quote = "";
  let current = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === "\\") current += text[++i] ?? "";
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === separator && depth === 0) {
      parts.push(current);
      current = "";
    } else current += ch;
  }
  parts.push(current);
  return parts;
}

function declarationsOf(body) {
  return splitOutside(body, ";").flatMap((declaration) => {
    const colon = declaration.indexOf(":");
    if (colon === -1) return [];
    return [
      [
        declaration.slice(0, colon).trim().toLowerCase(),
        declaration.slice(colon + 1).trim(),
      ],
    ];
  });
}

/**
 * Style rules and keyframes of a stylesheet, flattened: `{ chain, selector, declarations }` where `chain` is the
 * enclosing at-rules (`@media ...`, `@layer ...`). The built CSS is minified and not nested.
 */
export function parseStylesheet(
  css,
  chain = [],
  out = { rules: [], keyframes: [] },
) {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let i = 0;
  while (i < source.length) {
    const open = source.indexOf("{", i);
    const semicolon = source.indexOf(";", i);
    if (semicolon !== -1 && (open === -1 || semicolon < open)) {
      i = semicolon + 1; // @import, @charset, @layer a, b;
      continue;
    }
    if (open === -1) break;
    const prelude = source.slice(i, open).trim();
    const close = closingBrace(source, open);
    const body = source.slice(open + 1, close);
    i = close + 1;
    if (prelude.startsWith("@keyframes") || /^@-\w+-keyframes/.test(prelude))
      out.keyframes.push({ name: prelude.split(/\s+/)[1], body, chain });
    else if (prelude.startsWith("@font-face")) continue;
    else if (prelude.startsWith("@"))
      parseStylesheet(body, [...chain, prelude], out);
    else
      out.rules.push({
        chain,
        selector: prelude,
        declarations: declarationsOf(body),
      });
  }
  return out;
}

/** `selector` without its `:not(...)`, `:where(...)` and `:is(...)` groups, which do not require a class to exist. */
function withoutGroups(selector) {
  let out = selector;
  for (let guard = 0; guard < 10; guard++) {
    const next = out.replace(/:(?:not|where|is)\([^()]*\)/g, "");
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * Where cyan still reaches something the site uses, as one line each. The site's accent is spring (D17); gmt's cyan
 * survives only where nothing can show it. For the built `dist`:
 *
 *  - It reads every stylesheet and every `<style>` and `style=""` in the HTML, and looks at each declaration whose value
 *    names cyan: `var(--gmt-cyan...)`, or a literal colour that the vendored tokens give a `--gmt-cyan*` variable
 *    (`cyanLiterals`), as hex or `rgb()`.
 *  - The `--gmt-cyan*` definitions themselves are not findings (the vendored tokens define them).
 *  - Per selector and property the last declaration wins, so a vendored cyan value that theme.css re-declares is
 *    overridden, not a finding.
 *  - A declaration counts only if something uses it. A rule is used when every class or id in its selector appears
 *    in a page's HTML or in a script (the vendored widget rules, such as `.gmt-field`, are not). A custom property is
 *    used when a used declaration reads it with `var()`, directly or through other used custom properties.
 *    A keyframe is used when a used declaration names it.
 *  - Outside stylesheets: a cyan literal or `--gmt-cyan` in the HTML text or in a script is a finding.
 */
export async function cyanFindings(dist, literals = cyanLiterals()) {
  const files = await filesUnder(dist);
  const sheets = []; // { origin, css }
  const words = new Set();
  const findings = [];
  const wordsIn = (text) => {
    for (const [word] of text.matchAll(/[\w-]{2,}/g)) words.add(word);
  };
  for (const file of files) {
    const origin = file.slice(dist.length + 1);
    if (file.endsWith(".css")) {
      sheets.push({ origin, css: await readFile(file, "utf8") });
    } else if (file.endsWith(".html")) {
      const html = await readFile(file, "utf8");
      for (const [, css] of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g))
        sheets.push({ origin: `${origin} <style>`, css });
      for (const [, inline] of html.matchAll(/\sstyle="([^"]*)"/g))
        sheets.push({
          origin: `${origin} style=""`,
          css: `x{${decode(inline)}}`,
        });
      for (const [, names] of html.matchAll(/\sclass="([^"]*)"/g))
        wordsIn(names);
      const prose = html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, "");
      if (namesCyan(prose.replace(/\sstyle="[^"]*"/g, ""), literals))
        findings.push(`${origin}: the HTML names cyan`);
    } else if (file.endsWith(".js") || file.endsWith(".mjs")) {
      const script = await readFile(file, "utf8");
      wordsIn(script);
      if (namesCyan(script, literals))
        findings.push(`${origin}: the script names cyan`);
    }
  }

  // The last declaration of each (chain, selector, property) wins; one entry per single selector of a list.
  const effective = new Map();
  for (const { origin, css } of sheets) {
    const { rules, keyframes } = parseStylesheet(css);
    for (const { chain, selector, declarations } of rules) {
      for (const single of splitOutside(selector, ",").map((s) => s.trim())) {
        const classes = [
          ...withoutGroups(single).matchAll(/[.#]([\w-]+)/g),
        ].map((m) => m[1]);
        const used = classes.every((c) => words.has(c));
        // `:root` and `[data-theme=light]` have equal specificity, so the later of the two wins in the light theme
        // and only `:root` counts in the dark one: two views of the same cascade, each with its own winner.
        const normal = single.replace(/["']/g, "").replace(/\s+/g, "");
        const views =
          normal === ":root"
            ? ["dark", "light"]
            : normal === "[data-theme=light]"
              ? ["light"]
              : [single];
        for (const [property, value] of declarations) {
          const entry = { origin, selector: single, property, value, used };
          for (const view of views)
            effective.set(`${chain.join("|")}|${view}|${property}`, entry);
        }
      }
    }
    for (const { name, body } of keyframes)
      effective.set(`@keyframes|${name}`, { keyframes: name, body, origin });
  }

  // What the used declarations read: custom properties through var(), keyframes by name.
  const declarations = [...new Set(effective.values())].filter(
    (d) => d.property !== undefined,
  );
  const readProperties = new Set();
  const usedKeyframes = new Set();
  const read = (value) => {
    for (const [, name] of value.matchAll(/var\(\s*(--[\w-]+)/g))
      readProperties.add(name);
    for (const { keyframes } of effective.values())
      if (
        keyframes &&
        new RegExp(`(^|[\\s,:])${keyframes}([\\s,;]|$)`).test(value)
      )
        usedKeyframes.add(keyframes);
  };
  for (const d of declarations)
    if (d.used && !d.property.startsWith("--")) read(d.value);
  for (let grew = true; grew; ) {
    grew = false;
    const before = readProperties.size;
    for (const d of declarations)
      if (d.used && readProperties.has(d.property)) read(d.value);
    grew = readProperties.size > before;
  }

  for (const d of declarations) {
    if (!d.used || !namesCyan(d.value, literals)) continue;
    if (/^--gmt-cyan/.test(d.property)) continue; // a definition
    if (d.property.startsWith("--") && !readProperties.has(d.property))
      continue; // nothing reads it
    findings.push(
      `${d.origin}: ${d.selector} { ${d.property}: ${d.value} } uses cyan`,
    );
  }
  for (const k of effective.values()) {
    if (
      k.keyframes &&
      usedKeyframes.has(k.keyframes) &&
      namesCyan(k.body, literals)
    )
      findings.push(`${k.origin}: @keyframes ${k.keyframes} uses cyan`);
  }
  return findings;
}

const textOf = (html) =>
  decode(html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ")).trim();

/** `html` without the elements `name` opens, repeated so nested ones go too. */
function withoutElements(
  html,
  name,
  openTag = new RegExp(`<${name}\\b[^>]*>`),
) {
  const closing = `</${name}>`;
  let out = html;
  // Each pass removes one element and `out` only shrinks, so this ends: when nothing matches, or when an opening tag
  // has no closing one. No fixed count of removals (a long page has dozens of heading-anchor icons).
  for (;;) {
    const open = out.match(openTag);
    if (!open) break;
    const end = out.indexOf(closing, open.index);
    if (end === -1) break;
    out = out.slice(0, open.index) + out.slice(end + closing.length);
  }
  return out;
}

/** What the sighted see of a button: no icon, no keyboard-hint, no screen-reader-only text. */
function visibleLabel(inner) {
  const srOnly = /<span\b[^>]*class="[^"]*\bsr-only\b[^"]*"[^>]*>/;
  return textOf(
    withoutElements(
      withoutElements(withoutElements(inner, "svg"), "kbd"),
      "span",
      srOnly,
    ),
  );
}

/**
 * The theme control (#352, D1/D4): no `starlight-theme-select` anywhere (the toggle and its Starlight override are gone, and
 * the mobile menu has no copy of the gear), the settings gear (the header's, checked by `auditHeader`) is the only button
 * named "Settings" on the page, and the theme provider's script is inline in `<head>`, so `data-theme` is set before first
 * paint. The provider is recognised by what Starlight's own does not have: it defines `StarlightThemeProvider` (with an
 * `updatePickers` that Starlight's page may call, now a no-op), reads the `'starlight-theme'` key (D2), and does not look for
 * a `starlight-theme-select`, so a build that lost the override fails here.
 */
function auditThemeControl(html, where) {
  const failures = [];
  const fail = (rule) => failures.push(`${where}: ${rule}`);
  const selects = html.match(/<starlight-theme-select\b/g) ?? [];
  if (selects.length > 0)
    fail(
      `${selects.length} starlight-theme-select elements, expected none (the theme control is the settings gear's switch)`,
    );
  const settingsButtons = [...html.matchAll(/<button\b([^>]*)>/g)].filter(
    ([, rawAttrs]) =>
      (attributes(rawAttrs)["aria-label"] ?? "").trim() === SETTINGS_NAME,
  );
  if (settingsButtons.length > 1)
    fail(
      `${settingsButtons.length} buttons named "${SETTINGS_NAME}" on the page, expected only the header's`,
    );
  const head = html.slice(0, Math.max(html.indexOf("</head>"), 0));
  const inlineProvider = [
    ...head.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g),
  ].some(
    ([, rawAttrs, source]) =>
      attributes(rawAttrs).src === undefined &&
      source.includes("StarlightThemeProvider") &&
      source.includes("updatePickers") &&
      source.includes("'starlight-theme'") &&
      !source.includes("starlight-theme-select"),
  );
  if (!inlineProvider)
    fail(
      "the theme provider script is not inline in <head> (expected the override, ThemeProvider.astro)",
    );
  // #352 phase 13: the panel's starting states (Mute's `aria-pressed`, the Dark theme switch's `checked`) are made true from
  // `data-sound` and `data-theme` by an inline script after the controls (SettingsControl.astro), before the module runs.
  const controlsAt = Math.max(
    html.indexOf('id="settings-sound-mute"'),
    html.indexOf('id="settings-theme-dark"'),
  );
  const starters = [
    ...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g),
  ].filter(
    ([, rawAttrs, source]) =>
      attributes(rawAttrs).src === undefined &&
      ["settings-sound-mute", "aria-pressed", "dataset.sound"].every((t) =>
        source.includes(t),
      ) &&
      ["settings-theme-dark", "checked", "dataset.theme"].every((t) =>
        source.includes(t),
      ),
  );
  if (starters.length === 0)
    fail(
      "no inline script sets the settings panel's starting states (Mute's aria-pressed from data-sound, the Dark theme switch's checked from data-theme)",
    );
  else if (controlsAt === -1 || starters.every((m) => m.index < controlsAt))
    fail(
      "the settings panel's starting-state script comes before the controls it sets, expected it after them",
    );
  return failures;
}

/**
 * The volume row in the settings panel (#352 phase 5, D9): exactly one native `<input type="range">` named "Volume" (its
 * `aria-label`), running 1 to 11, and exactly one `<button>` named "Mute", a toggle (`aria-pressed`). Both are named only
 * for assistive technology: the mute button is an icon and the stem is drawn behind the range, so a build that lost either
 * name would still look right.
 */
function auditSoundControl(html, where) {
  const failures = [];
  const fail = (rule) => failures.push(`${where}: ${rule}`);
  const ranges = [...html.matchAll(/<input\b([^>]*)>/g)]
    .map(([, rawAttrs]) => attributes(rawAttrs))
    .filter((attrs) => attrs.type === "range");
  const volumes = ranges.filter(
    (attrs) => (attrs["aria-label"] ?? "").trim() === VOLUME_NAME,
  );
  if (volumes.length !== 1)
    fail(
      `${volumes.length} range inputs named "${VOLUME_NAME}", expected exactly 1 (the volume fader)`,
    );
  else if (volumes[0].min !== "1" || volumes[0].max !== "11")
    fail(
      `the "${VOLUME_NAME}" range runs ${volumes[0].min} to ${volumes[0].max}, expected 1 to 11`,
    );
  const mutes = [...html.matchAll(/<button\b([^>]*)>/g)]
    .map(([, rawAttrs]) => attributes(rawAttrs))
    .filter((attrs) => (attrs["aria-label"] ?? "").trim() === MUTE_NAME);
  if (mutes.length !== 1)
    fail(
      `${mutes.length} buttons named "${MUTE_NAME}", expected exactly 1 (the mute button)`,
    );
  else if (!("aria-pressed" in mutes[0]))
    fail(
      `button "${MUTE_NAME}" has no aria-pressed, expected a toggle that says whether sound is muted`,
    );
  return failures;
}

/**
 * The aura's controls (#352 phase 7, D14). The markup is the same on every page; what differs is `data-aura`, which an
 * inline script sets on the landing alone (HeroLeaves.astro) and which a stylesheet's `html:not([data-aura])` rule needs
 * before it shows them (`auraCssFindings`). So: exactly one switch named "Aura" (the text of the `<label>` around the
 * `settings-aura` checkbox), exactly one radio group named "Aura track" holding a "forest" and an "overhead" radio, and an
 * inline script that mentions `data-aura` on the landing and on no other page.
 */
function auditAura(html, where, landing) {
  const failures = [];
  const fail = (rule) => failures.push(`${where}: ${rule}`);
  const switches = [
    ...html.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/g),
  ].filter(([, inner]) => {
    const input = inner.match(/<input\b([^>]*)>/)?.[1];
    if (input === undefined) return false;
    const attrs = attributes(input);
    return (
      attrs.type === "checkbox" &&
      attrs.role === "switch" &&
      attrs.id === "settings-aura" &&
      inner.replace(/<[^>]*>/g, "").trim() === AURA_NAME
    );
  });
  if (switches.length !== 1)
    fail(
      `${switches.length} switches named "${AURA_NAME}", expected exactly 1 (the aura switch)`,
    );
  const groups = [
    ...html.matchAll(/<div\b([^>]*)>((?:(?!<div\b)[\s\S])*?)<\/div>/g),
  ].filter(
    ([, rawAttrs]) =>
      attributes(rawAttrs).role === "radiogroup" &&
      (attributes(rawAttrs)["aria-label"] ?? "").trim() === AURA_TRACK_NAME,
  );
  if (groups.length !== 1)
    fail(
      `${groups.length} radio groups named "${AURA_TRACK_NAME}", expected exactly 1 (the aura track pair)`,
    );
  else {
    const values = [...groups[0][2].matchAll(/<input\b([^>]*)>/g)]
      .map(([, rawAttrs]) => attributes(rawAttrs))
      .filter((attrs) => attrs.type === "radio")
      .map((attrs) => attrs.value)
      .sort();
    if (values.join() !== "forest,overhead")
      fail(
        `the "${AURA_TRACK_NAME}" radios are [${values}], expected forest and overhead`,
      );
  }
  const marks = [
    ...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g),
  ].filter(
    ([, rawAttrs, body]) =>
      !("src" in attributes(rawAttrs)) && body.includes("data-aura"),
  );
  if (landing && marks.length === 0)
    fail(
      "the landing has no inline script that sets data-aura, expected one (the aura is the landing's alone)",
    );
  if (!landing && marks.length > 0)
    fail(
      "sets data-aura, which only the landing may (the aura is the landing's alone)",
    );
  return failures;
}

/** A stylesheet that hides the aura's controls where `<html>` has no `data-aura`. Returns failures. */
async function auraCssFindings(dist) {
  for (const file of await filesUnder(dist)) {
    if (!file.endsWith(".css")) continue;
    if (
      /html:not\(\[data-aura\]\)[^{}]*\.settings-aura[^{}]*\{[^}]*display:\s*none/.test(
        await readFile(file, "utf8"),
      )
    )
      return [];
  }
  return [
    "aura: no stylesheet hides the aura controls under html:not([data-aura]) (settings-control.css, plan #352 phase 7)",
  ];
}

/**
 * The rule that hides the right group's other chips below 50rem (Header.astro, unlayered), in the built CSS (#352 phase 13).
 * Every rule that hides a `.social-icons` child must exclude the gear's wrapper, `:not([data-settings-control])`, there must
 * be one, and no rule may hide the gear (`.settings-toggle`, `.settings-control`, `[data-settings-control]`) outside a `:not()`.
 * A selector that also hid the gear would strand phones, and the landing, which has no mobile menu, would have no route at all.
 */
async function chipHidingCssFindings(dist) {
  const findings = [];
  let hiding = 0;
  for (const file of await filesUnder(dist)) {
    if (!file.endsWith(".css")) continue;
    const css = await readFile(file, "utf8");
    for (const [, selector] of css.matchAll(
      /([^{}@]+)\{[^{}]*\bdisplay:\s*none\b[^{}]*\}/g,
    )) {
      for (const one of selector.split(",")) {
        // The rule's subject is the rightmost compound selector. A rule hides the group's chips only when that subject is a
        // direct child of `.social-icons` (`>` right after it, its scope suffix `:where(...)` allowed, nothing after the child
        // compound); Starlight's own `.social-icons:empty` and a descendant like `.social-icons a>svg` are about other things.
        const flat = one.replace(/:where\([^)]*\)/g, "").trim();
        if (/\.social-icons\s*>\s*[^\s>+~]+$/.test(flat)) {
          hiding++;
          if (!one.includes(":not([data-settings-control])"))
            findings.push(
              `chips: ${one.trim()} { display: none } does not exclude :not([data-settings-control]), expected the gear to stay in the bar below 50rem`,
            );
        }
        // The gear is hidden only when it, or its wrapper, is the subject: `.settings-control .x` hides something inside it.
        const subject = flat
          .replace(/:not\([^)]*\)/g, "")
          .split(/[\s>+~]+/)
          .filter(Boolean)
          .at(-1);
        if (
          /\.settings-toggle|\.settings-control|\[data-settings-control\]/.test(
            subject ?? "",
          )
        )
          findings.push(
            `chips: ${one.trim()} { display: none } hides the settings gear`,
          );
      }
    }
  }
  if (hiding === 0)
    findings.push(
      "chips: no rule hides the right group's other chips below 50rem (Header.astro), expected one that excludes :not([data-settings-control])",
    );
  return findings;
}

/** The attribute on the landing header's root that switches the entrance on (Header.astro). */
const ENTRANCE_MARKER = "data-landing-entrance";
const ENTRANCE_KEYFRAMES = /^header-entrance-/;
const NO_PREFERENCE = "@media(prefers-reduced-motion:no-preference)";
const underNoPreference = (chain) =>
  chain.length === 1 && chain[0].replace(/\s+/g, "") === NO_PREFERENCE;
/** A selector that names something in the header: its root, title, search, the gear, chips or right group. */
const HEADER_ITEM =
  /\.(?:header|title-wrapper|settings-toggle|dox-link|social-icons|right-group)(?![\w-])|\.header-chip(?![\w-])|(?:^|[\s>+~,(])header(?![\w-])|\[data-landing-entrance/;

/**
 * The entrance's markup (#266 phase 3): the marker is on the landing's header and nowhere else, the landing's header
 * holds the internal-arrival script inline, and no header element is hidden by an inline style.
 */
function auditEntranceMarkup(html, where, landing) {
  const failures = [];
  const fail = (rule) => failures.push(`${where}: ${rule}`);
  const head = headerOf(html);
  const marked = new RegExp(`\\s${ENTRANCE_MARKER}(?=[\\s>=/])`).test(head);
  if (landing && !marked)
    fail(`the header has no entrance marker (${ENTRANCE_MARKER})`);
  if (!landing && marked)
    fail(
      `the header carries the entrance marker, which only the landing's may`,
    );
  if (landing) {
    const inline = [
      ...head.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g),
    ].some(
      ([, attrs, source]) =>
        attributes(attrs).src === undefined &&
        source.includes("document.referrer") &&
        source.includes("data-entrance-off"),
    );
    if (!inline)
      fail(
        "the header holds no inline internal-arrival script (one reading document.referrer and setting data-entrance-off)",
      );
  }
  for (const [, style] of head.matchAll(/\sstyle="([^"]*)"/g))
    if (/(^|;)\s*opacity\s*:\s*0(?:\.0*)?%?\s*(;|!|$)/i.test(decode(style)))
      fail(`a header element has style="${style}", hidden until a script runs`);
  return failures;
}

/** Splits at `separator` outside parentheses. */
function splitOutsideParens(text, separator) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === separator && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else current += ch;
  }
  parts.push(current.trim());
  return parts.filter((part) => part !== "");
}

/** The whitespace-separated tokens of one animation, parentheses kept whole. */
function animationTokens(animation) {
  const tokens = [];
  let depth = 0;
  let current = "";
  for (const ch of animation) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (/\s/.test(ch) && depth === 0) {
      if (current !== "") tokens.push(current);
      current = "";
    } else current += ch;
  }
  if (current !== "") tokens.push(current);
  return tokens;
}

/**
 * A time expression in seconds: `.6s`, `600ms`, `var(--entrance-x)`, or a `calc()` of those with `+` and `*`; NaN when it is
 * anything else. `properties` maps a custom property to its value.
 */
export function seconds(expression, properties) {
  let text = expression.trim();
  for (let guard = 0; guard < 8 && /var\(/.test(text); guard++)
    text = text.replace(/var\((--[\w-]+)\)/g, (_, name) =>
      properties.has(name) ? `(${properties.get(name)})` : "NaN",
    );
  text = text
    .replace(/\bcalc\(/g, "(")
    .replace(/(\d*\.?\d+)(ms|s)\b/g, (_, n, unit) =>
      String(unit === "ms" ? Number(n) / 1000 : Number(n)),
    );
  if (!/^[\d.+*\s()-]+$/.test(text)) return Number.NaN;
  try {
    return Number(new Function(`return (${text});`)());
  } catch {
    return Number.NaN;
  }
}

/**
 * Which chip of the right group a rule's selector names, in the built CSS: the Dox link (`.dox-link`), the gear
 * (`.settings-toggle`), or a link counted by the chips after the first that is not Dox (`...:not(.dox-link)`): none is
 * the heart (#398), one (`+a.header-chip`) is GitHub, two is Discord. Undefined for anything else.
 */
function chipRole(selector) {
  const sel = selector.replace(/\s+/g, "");
  if (sel.includes(".settings-toggle")) return "the settings gear";
  if (sel.includes(".dox-link") && !sel.includes(":not(.dox-link)"))
    return "the Dox link";
  if (sel.includes("header-chip") && sel.includes(":not(.dox-link)")) {
    const after = sel.slice(sel.indexOf(":not(.dox-link)"));
    return ["the heart", "GitHub", "Discord"][
      (after.match(/[+~]/g) ?? []).length
    ];
  }
  return undefined;
}

/** The colour pass's order (#352, D16; #398 put the heart first): the order the chips stand in. */
const CHIP_ORDER = [
  "the Dox link",
  "the heart",
  "GitHub",
  "Discord",
  "the settings gear",
];

/**
 * An entrance animation's parts: each `header-entrance-*` animation in the shorthand, with its duration and delay
 * expressions (the first and second time in it).
 */
function entranceAnimations(value) {
  return splitOutsideParens(value, ",")
    .map((animation) => {
      const tokens = animationTokens(animation);
      const name = tokens.find((t) => ENTRANCE_KEYFRAMES.test(t));
      const times = tokens.filter(
        (t) => /^[\d.]+m?s$/.test(t) || /^(calc|var)\(/.test(t),
      );
      return name === undefined
        ? undefined
        : { name, duration: times[0], delay: times[1] ?? "0s", tokens };
    })
    .filter((a) => a !== undefined);
}

/**
 * The landing header's chips (#352, D16): the Dox link fades and takes the colour pass; the heart, GitHub, Discord and the gear take the
 * colour pass and do not fade (they are northguild.dev's); the pass starts once the Dox fade has ended; every chip starts
 * from northguild.dev's resting grey (the `header-entrance-ink` keyframe's first frame, `--gmt-ice-dim`, held by the
 * `backwards` fill); and the pass's delays rise Dox < heart < GitHub < Discord < gear, the order the chips stand in.
 */
function chipFindings(chips, properties, inkKeyframe) {
  const findings = [];
  if (!/--gmt-ice-dim/.test(inkKeyframe))
    findings.push(
      "@keyframes header-entrance-ink does not start from var(--gmt-ice-dim), expected every chip to start grey",
    );
  for (const role of CHIP_ORDER)
    if (chips.get(role)?.ink === undefined)
      findings.push(`${role} has no colour pass (header-entrance-ink)`);
  if (chips.get("the Dox link")?.fade === undefined)
    findings.push("the Dox link has no fade (header-entrance-fade)");
  if (chips.get("the settings gear")?.fade !== undefined)
    findings.push(
      "the settings gear has a fade, expected none (it is northguild.dev's, there from the first paint)",
    );
  const delays = CHIP_ORDER.map((role) => {
    const delay = chips.get(role)?.ink?.delay;
    return delay === undefined ? undefined : seconds(delay, properties);
  });
  if (delays.every((d) => d !== undefined)) {
    const ordered = delays.every(
      (d, k) => Number.isFinite(d) && (k === 0 || d > delays[k - 1]),
    );
    if (!ordered)
      findings.push(
        `the colour pass's delays are not in the order Dox < heart < GitHub < Discord < gear (${CHIP_ORDER.map((role, k) => `${role} ${delays[k]}s`).join(", ")})`,
      );
  }
  const dox = chips.get("the Dox link");
  if (dox?.fade !== undefined && delays[0] !== undefined) {
    const fadeEnd =
      seconds(dox.fade.delay, properties) +
      seconds(dox.fade.duration ?? "0s", properties);
    if (!(delays[0] >= fadeEnd))
      findings.push(
        `the colour pass starts at ${delays[0]}s, before the Dox fade ends at ${fadeEnd}s`,
      );
  }
  return findings;
}

/**
 * The entrance's built CSS (#266 phase 3), over every stylesheet and `<style>`: the `header-entrance-*` keyframes exist,
 * each sits under the no-preference query alone, so does every rule that names one in an animation, and no rule gives a
 * header item `opacity: 0` (a keyframe may; it is not a rule).
 */
export async function entranceCssFindings(dist) {
  const findings = [];
  const sheets = [];
  for (const file of await filesUnder(dist)) {
    const origin = file.slice(dist.length + 1);
    if (file.endsWith(".css"))
      sheets.push({ origin, css: await readFile(file, "utf8") });
    else if (file.endsWith(".html"))
      for (const [, css] of (await readFile(file, "utf8")).matchAll(
        /<style\b[^>]*>([\s\S]*?)<\/style>/g,
      ))
        sheets.push({ origin: `${origin} <style>`, css });
  }
  let keyframes = 0;
  const properties = new Map();
  const chips = new Map();
  let inkFrom = "";
  for (const { origin, css } of sheets) {
    const parsed = parseStylesheet(css);
    for (const k of parsed.keyframes) {
      if (k.name === "header-entrance-ink") inkFrom += k.body;
      if (!ENTRANCE_KEYFRAMES.test(k.name)) continue;
      keyframes++;
      if (!underNoPreference(k.chain))
        findings.push(
          `${origin}: @keyframes ${k.name} is not only under @media (prefers-reduced-motion: no-preference)`,
        );
      // Only opacity, transform and colour animate (D6, D8): nothing that repaints or relays out.
      for (const [, property] of k.body.matchAll(/(?:^|[{;\s])([a-z-]+)\s*:/g))
        if (!["opacity", "transform", "color"].includes(property))
          findings.push(
            `${origin}: @keyframes ${k.name} animates ${property}, expected only opacity, transform and color`,
          );
    }
    for (const { chain, selector, declarations } of parsed.rules) {
      for (const [property, value] of declarations) {
        if (property.startsWith("--entrance-")) properties.set(property, value);
        if (
          /^animation(-name)?$/.test(property) &&
          /(^|[\s,])header-entrance-/.test(value)
        ) {
          const where = `${origin}: ${selector} { ${property}: ${value} }`;
          const role = chipRole(selector);
          if (role !== undefined) {
            const entry = chips.get(role) ?? {};
            for (const a of entranceAnimations(value)) {
              if (a.name === "header-entrance-fade") entry.fade = a;
              if (a.name === "header-entrance-ink") entry.ink = a;
            }
            if (!/\bbackwards\b/.test(value))
              findings.push(
                `${where} has no backwards fill, so ${role} is not grey from the first paint`,
              );
            chips.set(role, entry);
          }
          if (!selector.includes("[data-landing-entrance]"))
            findings.push(`${where} is not scoped to [data-landing-entrance]`);
          if (
            !selector.replace(/\s+/g, "").includes(":not([data-entrance-off])")
          )
            findings.push(`${where} is not gated by :not([data-entrance-off])`);
          if (/\b(forwards|both)\b/.test(value))
            findings.push(
              `${where} keeps an end state (forwards/both), expected backwards`,
            );
          if (value.includes("header-entrance-fade")) {
            // The shield and wordmark are static, the heart, GitHub and Discord do not fade, and the search fade is the open
            // button alone (the dialog inside <site-search> holds buttons that would replay each time it opens).
            if (/\.wordmark|\.title-wrapper|header-chip/.test(selector))
              findings.push(
                `${where} fades the wordmark, the title wrapper or a header chip`,
              );
            if (
              /site-search/.test(selector) &&
              !/>\s*button\[data-open-modal\]\s*$/.test(selector)
            )
              findings.push(
                `${where} fades more than the search open button (expected site-search > button[data-open-modal])`,
              );
          }
        }
        if (
          /^animation(-name)?$/.test(property) &&
          /(^|[\s,])header-entrance-/.test(value) &&
          !underNoPreference(chain)
        )
          findings.push(
            `${origin}: ${selector} { ${property}: ${value} } animates the entrance outside @media (prefers-reduced-motion: no-preference)`,
          );
        if (
          property === "opacity" &&
          /^0(\.0*)?%?(\s*!important)?$/.test(value.trim()) &&
          HEADER_ITEM.test(selector)
        )
          findings.push(
            `${origin}: ${selector} { opacity: 0 } hides a header item outside a keyframe`,
          );
      }
    }
  }
  if (keyframes === 0)
    findings.push("no header-entrance-* keyframes in the build's CSS");
  else findings.push(...chipFindings(chips, properties, inkFrom));
  return findings;
}

/** Failures in how a page's controls are named (WCAG 4.1.2 and 2.5.3). */
function auditControls(html, where) {
  const failures = [];
  const fail = (rule) => failures.push(`${where}: ${rule}`);
  const buttons = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)];
  let hasSearch = false;
  for (const [, rawAttrs, inner] of buttons) {
    const attrs = attributes(rawAttrs);
    if ("data-open-modal" in attrs) hasSearch = true;
    const ariaLabel = (attrs["aria-label"] ?? "").trim();
    const hidden = (re) => withoutElements(inner, "span", re);
    const contentName = textOf(
      hidden(/<span\b[^>]*aria-hidden="true"[^>]*>/).replace(
        /<svg\b[\s\S]*?<\/svg>/g,
        "",
      ),
    );
    const named =
      ariaLabel !== "" ||
      (attrs["aria-labelledby"] ?? "").trim() !== "" ||
      contentName !== "" ||
      (attrs.title ?? "").trim() !== "";
    const describe = rawAttrs.trim().slice(0, 60);
    if (!named) fail(`button (${describe}) has no accessible name`);
    const visible = visibleLabel(inner);
    if (
      ariaLabel !== "" &&
      visible !== "" &&
      !ariaLabel.toLowerCase().includes(visible.toLowerCase())
    )
      fail(
        `button "${visible}": aria-label "${ariaLabel}" does not contain its visible text (WCAG 2.5.3)`,
      );
  }
  if (!hasSearch) fail("no search button (data-open-modal)");

  const labels = [
    ...html.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/g),
  ].filter(([, inner]) => textOf(withoutElements(inner, "select")) !== "");
  for (const select of html.matchAll(/<select\b([^>]*)>/g)) {
    const attrs = attributes(select[1]);
    const inLabel = labels.some(
      (label) =>
        select.index > label.index &&
        select.index < label.index + label[0].length,
    );
    if (!inLabel && (attrs["aria-label"] ?? "").trim() === "")
      fail("select has no label");
  }
  return failures;
}

/** The largest minimum height, in px, that a built stylesheet gives an element with `role=tab`; undefined when none does. */
function tabMinHeightPx(css) {
  let largest;
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/\[role=["']?tab["']?\]/.test(selector)) continue;
    for (const [, value, unit] of body.matchAll(
      /min-(?:block-size|height)\s*:\s*([\d.]+)(px|rem)/g,
    )) {
      const px = Number(value) * (unit === "rem" ? PX_PER_REM : 1);
      if (largest === undefined || px > largest) largest = px;
    }
  }
  return largest;
}

// The hero's loader is the page script Astro builds from HeroLeaves.astro; the effect (OGL and the particles) is
// src/hero/particles.ts, a chunk of its own that only the loader's dynamic import reaches.
const isHeroLoader = (reference) => /(^|\/)HeroLeaves\.[^/]*$/.test(reference);
const isHeroChunk = (reference) => /(^|\/)particles\.[^/]*$/.test(reference);

/** The scripts and modulepreloads a page names, as the URLs the HTML gives. */
function scriptReferences(html) {
  return [
    ...tagsOf(html, "script").map((a) => a.src),
    ...tagsOf(html, "link")
      .filter((a) => a.rel === "modulepreload")
      .map((a) => a.href),
  ].filter(Boolean);
}

const fileOf = (dist, reference) =>
  join(dist, reference.replace(/^\/worktree\//, ""));

/** `from"./x.js"` and `import"./x.js"`, not `import("./x.js")`, which is a dynamic import. The bundler quotes with `"` or a backtick. */
const staticImportsOf = (source) => [
  ...[...source.matchAll(/\bfrom\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]),
  ...[...source.matchAll(/\bimport\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]),
];
/** Dynamic imports, also as the bundler wraps them: `import("./x.js")` inside a preload helper call. */
const dynamicImportsOf = (source) =>
  [...source.matchAll(/\bimport\(\s*["'`]([^"'`]+)["'`]\s*\)/g)].map(
    (m) => m[1],
  );

/** Code a page loads up front: a script or modulepreload for a chunk `isChunk` names, or a page script importing it statically. */
async function loadedUpFront(html, dist, isChunk) {
  const references = scriptReferences(html);
  if (references.some(isChunk)) return true;
  for (const reference of references) {
    let source;
    try {
      source = await readFile(fileOf(dist, reference), "utf8");
    } catch {
      continue;
    }
    if (staticImportsOf(source).some(isChunk)) return true;
  }
  return false;
}

// The sound engine (#352 phase 4, D7) is src/lib/sound/engine.ts, a chunk of its own that only cue.ts's dynamic import
// reaches, so no page's first paint carries audio code.
const isEngineChunk = (reference) => /(^|\/)engine\.[^/]*$/.test(reference);

/** The engine rule: no page loads the engine up front (a script, a modulepreload or a static import). Returns failures. */
async function auditEngine(html, dist) {
  return (await loadedUpFront(html, dist, isEngineChunk))
    ? ["loads the sound engine up front; only cue.ts's import() may reach it"]
    : [];
}

// D18's budget: the loader at most 2 KB gzipped, everything it imports, together, at most 32 KB gzipped.
export const HERO_LOADER_BUDGET = 2 * 1024;
export const HERO_EFFECT_BUDGET = 32 * 1024;
const gzipped = (buffer) => gzipSync(buffer, { level: 9 }).length;

/** `files` and everything they import statically, as paths (a file that cannot be read is skipped). */
async function staticClosure(files) {
  const seen = new Set();
  const queue = [...files];
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    let text;
    try {
      text = await readFile(file, "utf8");
    } catch {
      continue;
    }
    for (const specifier of staticImportsOf(text))
      if (specifier.startsWith(".")) queue.push(join(dirname(file), specifier));
  }
  return [...seen];
}

const totalGzipped = async (files) => {
  let total = 0;
  for (const file of files) total += gzipped(await readFile(file));
  return total;
};

/**
 * The hero (D18). `landing` is true for the root, the only page that loads the loader and carries the art box.
 * Returns failure rules, without the page's label.
 */
async function auditHero(html, dist, landing) {
  const failures = [];
  const loaders = scriptReferences(html).filter(isHeroLoader);
  if (await loadedUpFront(html, dist, isHeroChunk))
    failures.push("loads the hero effect up front");
  if (!landing) {
    if (loaders.length > 0)
      failures.push("loads the hero loader; only the landing may");
    if (/\bdata-hero-art\b/.test(html))
      failures.push("carries the hero's art box; only the landing may");
    return failures;
  }

  if (loaders.length !== 1) {
    failures.push(`loads ${loaders.length} hero loaders, expected 1`);
  } else {
    const loaderFile = fileOf(dist, loaders[0]);
    try {
      // What ships up front: the loader and whatever it imports statically (the bundler's preload helper).
      const size = await totalGzipped(await staticClosure([loaderFile]));
      if (size > HERO_LOADER_BUDGET)
        failures.push(
          `the hero loader is ${size} B gzipped, over the ${HERO_LOADER_BUDGET} B budget`,
        );
      // What the loader fetches later: the effect chunk, with everything that imports.
      const entries = dynamicImportsOf(await readFile(loaderFile, "utf8"))
        .filter(isHeroChunk)
        .map((entry) => join(dirname(loaderFile), entry));
      if (entries.length === 0)
        failures.push(
          "the hero loader has no dynamic import() of the effect chunk",
        );
      const total = await totalGzipped(await staticClosure(entries));
      if (total > HERO_EFFECT_BUDGET)
        failures.push(
          `the hero effect and what it imports are ${total} B gzipped, over the ${HERO_EFFECT_BUDGET} B budget`,
        );
    } catch (error) {
      failures.push(`the hero loader cannot be read (${error.message})`);
    }
  }

  // Decorative (D18): the still SVG and the canvas are hidden from assistive technology; the heading and the link carry
  // the meaning.
  const canvases = [...html.matchAll(/<canvas\b[^>]*>/g)].map((m) =>
    attributes(m[0].slice(7, -1)),
  );
  if (canvases.length !== 1)
    failures.push(
      `has ${canvases.length} <canvas> elements, expected the hero's 1`,
    );
  for (const canvas of canvases)
    if (canvas["aria-hidden"] !== "true")
      failures.push('the hero canvas is not aria-hidden="true"');
  const stills = [...html.matchAll(/<svg\b[^>]*>/g)]
    .map((m) => attributes(m[0].slice(4, -1)))
    .filter((a) => /(^|\s)hero-still(\s|$)/.test(a.class ?? ""));
  if (stills.length !== 1)
    failures.push(`has ${stills.length} hero still SVGs, expected 1`);
  for (const still of stills)
    if (still["aria-hidden"] !== "true")
      failures.push('the hero still SVG is not aria-hidden="true"');
  return failures;
}

async function auditPage(path, dist, descriptions, options) {
  const failures = [];
  const fail = (rule) => failures.push(`${label(path)}: ${rule}`);
  let html;
  try {
    html = await readFile(join(dist, pageFile(path)), "utf8");
  } catch {
    fail(`${pageFile(path)} is missing from the build`);
    return failures;
  }

  const metas = tagsOf(html, "meta");
  const metaContent = (key, value) =>
    metas.find((m) => m[key] === value)?.content;

  const description = metaContent("name", "description");
  if (description === undefined || description === "") {
    fail("no meta description");
  } else {
    if (path !== "" && description === SITE_DEFAULT_DESCRIPTION)
      fail(
        "meta description is the site default: the page has no description of its own",
      );
    if (description.length > MAX_DESCRIPTION)
      fail(
        `meta description is ${description.length} characters, over ${MAX_DESCRIPTION}`,
      );
    const seenAt = descriptions.get(description);
    if (seenAt === undefined) descriptions.set(description, path);
    else fail(`meta description is not unique: same as ${label(seenAt)}`);
  }

  const canonicals = tagsOf(html, "link").filter((l) => l.rel === "canonical");
  if (canonicals.length !== 1)
    fail(`${canonicals.length} canonical links, expected exactly 1`);
  else if (canonicals[0].href !== pageUrl(path))
    fail(`canonical is ${canonicals[0].href}, expected ${pageUrl(path)}`);

  for (const property of [
    "og:title",
    "og:description",
    "og:url",
    "og:site_name",
  ]) {
    if (!metaContent("property", property)) fail(`no ${property} tag`);
  }
  const card = metaContent("name", "twitter:card");
  if (card === undefined) fail("no twitter:card tag");
  else if (card !== "summary_large_image")
    fail(`twitter:card is ${card}, expected summary_large_image`);
  for (const rule of auditShare(html, dist, path === "" ? "site" : path))
    fail(rule);
  for (const rule of auditIcons(html, dist)) fail(rule);
  for (const rule of auditDescribedBy(html, dist)) fail(rule);
  for (const rule of auditTitle(html)) fail(rule);

  const ld = jsonLdTypes(html);
  if (ld.error)
    fail(ld.error.startsWith("JSON-LD") ? ld.error : `JSON-LD: ${ld.error}`);
  else {
    const expected = expectedJsonLdTypes(path);
    if (ld.types.join(",") !== expected.join(","))
      fail(`JSON-LD types are [${ld.types}], expected [${expected}]`);
  }

  for (const rule of await auditHero(html, dist, path === "")) fail(rule);
  for (const rule of await auditEngine(html, dist)) fail(rule);

  failures.push(...auditControls(html, label(path)));
  failures.push(...auditThemeControl(html, label(path)));
  failures.push(...auditSoundControl(html, label(path)));
  failures.push(...auditAura(html, label(path), path === ""));
  failures.push(
    ...auditHeader(html, label(path), { onAbout: path === "about" }),
  );
  failures.push(
    ...auditMobileMenu(html, label(path), { required: path !== "" }),
  );
  if (path === "about") failures.push(...auditAbout(html, label(path)));
  failures.push(...auditEntranceMarkup(html, label(path), path === ""));
  failures.push(...auditSvgs(html, label(path)));

  // Ids are unique in a document (HTML Living Standard, "the id attribute"); the header's and the footer's marks each
  // find their gradients by id (phase 15).
  const ids = new Map();
  for (const [, id] of html.matchAll(/\sid="([^"]*)"/g))
    ids.set(id, (ids.get(id) ?? 0) + 1);
  for (const [id, count] of ids)
    if (count > 1) fail(`id "${id}" appears ${count} times`);

  // A second NorthGuild logo (phase 15): the organisation's GitHub avatar, which the footer once showed beside the
  // header's own mark.
  for (const img of tagsOf(html, "img"))
    if (ORG_AVATAR.test(img.src ?? ""))
      fail(`shows ${img.src}, a second logo beside the header's mark`);

  // No page carries the project footer, the licence, CLI version and maintainers block the footer once had (the user,
  // 2026-11-04: "lose this content that is on every damn page"). Found by what it said, not only by its class name.
  if (
    /class="[^"]*\bproject-footer\b/.test(html) ||
    /aria-label="Maintainers"/.test(html) ||
    /CLI Version:/.test(html)
  )
    fail(
      "carries the project footer (licence, version or maintainers); no page has one",
    );

  const times = tagsOf(html, "time");

  // No "Edit page" link on any page, the landing included.
  if (tagsOf(html, "a").some((a) => GITHUB_EDIT.test(a.href ?? "")))
    fail("carries an edit link to GitHub; no page has one");

  // The landing has no footer (phase 15): no date.
  if (path === "") {
    if (times.length > 0)
      fail("the landing carries a last updated date; it has no footer");
    return failures;
  }

  // Last updated (D11): the rendered <time> must be the independently computed date.
  const expectedDate = options.expectedDate(path);
  if (times.length === 0) fail("no last updated date (<time>) on the page");
  else if (expectedDate === undefined)
    fail("no source file to compute the expected last updated date from");
  else {
    const shown = times[0].datetime?.slice(0, 10);
    if (shown !== expectedDate)
      fail(
        `last updated is ${shown}, expected ${expectedDate} (git log --follow)`,
      );
  }
  return failures;
}

// Every <url> of every sitemap the index names: its <loc>, and its <lastmod> where it has one.
async function sitemapEntries(dist) {
  const index = await readFile(join(dist, "sitemap-index.xml"), "utf8");
  const entries = [];
  for (const [, loc] of index.matchAll(/<loc>([^<]*)<\/loc>/g)) {
    const file = loc.replace(/^https:\/\/northguild\.dev\/worktree\//, "");
    const sitemap = await readFile(join(dist, file), "utf8");
    for (const [, body] of sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g))
      entries.push({
        loc: /<loc>([^<]*)<\/loc>/.exec(body)?.[1],
        lastmod: /<lastmod>([^<]*)<\/lastmod>/.exec(body)?.[1],
      });
  }
  return entries;
}

// A W3C Datetime (the profile of ISO 8601 the sitemaps.org protocol names for <lastmod>): a year, a month, a date, or a
// date with hours and minutes, optionally seconds and a fraction of a second, then a time zone designator.
const W3C_DATETIME =
  /^\d{4}(-\d{2}(-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?)?)?$/;

// The sitemap's <lastmod> is the page's footer date (D1 of plan 287): each page but the landing carries one equal to
// its built <time datetime>, and the landing, which has no footer, carries none.
async function lastmodFailures(dist, entries) {
  const failures = [];
  for (const { loc, lastmod } of entries) {
    const path = PAGE_PATHS.find((p) => pageUrl(p) === loc);
    if (path === undefined) continue; // not one of the pages: reported by the URL check
    if (path === "") {
      if (lastmod !== undefined)
        failures.push(
          `sitemap: ${loc} has a lastmod (${lastmod}), but the landing has no footer date`,
        );
      continue;
    }
    if (lastmod === undefined) {
      failures.push(`sitemap: ${loc} has no lastmod`);
      continue;
    }
    if (!W3C_DATETIME.test(lastmod))
      failures.push(`sitemap: ${loc} lastmod ${lastmod} is not a W3C Datetime`);
    let footer;
    try {
      const html = await readFile(join(dist, path, "index.html"), "utf8");
      footer = tagsOf(html, "time")[0]?.datetime;
    } catch {
      continue; // the page is missing: reported with the page rules
    }
    // A page with no footer date is the page rules' finding, not a second one here.
    if (footer !== undefined && lastmod !== footer)
      failures.push(
        `sitemap: ${loc} lastmod ${lastmod} differs from the footer date ${footer}`,
      );
  }
  return failures;
}

async function filesUnder(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((e) =>
      e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)],
    ),
  );
  return nested.flat();
}

/** The item lines of a llmstxt.org file: `- [name](url): notes`. */
function llmsItems(text) {
  let section = "";
  const items = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("## ")) section = line.slice(3).trim();
    if (!line.startsWith("- ")) continue;
    const m = line.match(/^- \[([^\]]*)\]\(([^)]*)\)(?:: (.*))?$/);
    items.push(
      m
        ? { title: m[1], url: m[2], notes: m[3] ?? "", section }
        : { malformed: line },
    );
  }
  return items;
}

/**
 * D9: `## Optional` (llmstxt.org: links an agent can skip when context is short) holds the changelog and the About page
 * (#398), neither of which is how to use the tool.
 */
const OPTIONAL_PATHS = ["changelog", "about"];

async function auditLlms(dist, descriptions) {
  const failures = [];
  let text;
  try {
    text = await readFile(join(dist, "llms.txt"), "utf8");
  } catch {
    return ["llms.txt is missing from the build"];
  }
  const lines = text.replace(/^\uFEFF/, "").split("\n");
  if (!/^# \S/.test(lines[0] ?? ""))
    failures.push("llms.txt: does not open with an H1 naming the site");
  if (!lines.some((l) => /^> \S/.test(l)))
    failures.push("llms.txt: has no blockquote summary");
  const items = llmsItems(text);
  const seen = new Set();
  for (const item of items) {
    if (item.malformed) {
      failures.push(`llms.txt: not a link item: ${item.malformed}`);
      continue;
    }
    seen.add(item.url);
    const path = PAGE_PATHS.find((p) => pageUrl(p) === item.url);
    if (path === undefined) {
      failures.push(
        `llms.txt: ${item.url} is not one of the ${PAGE_PATHS.length} pages`,
      );
      continue;
    }
    const expectedSection = OPTIONAL_PATHS.includes(path)
      ? "Optional"
      : "Documentation";
    if (item.section !== expectedSection)
      failures.push(
        `llms.txt: ${item.url} is under "## ${item.section}", expected "## ${expectedSection}"`,
      );
    if (item.title === "") failures.push(`llms.txt: ${item.url} has no title`);
    if (item.notes === "")
      failures.push(`llms.txt: ${item.url} has no description`);
    else if (descriptions.get(item.notes) !== path)
      failures.push(`llms.txt: ${item.url} description is not the page's own`);
  }
  for (const path of PAGE_PATHS)
    if (!seen.has(pageUrl(path)))
      failures.push(`llms.txt: ${pageUrl(path)} is missing`);
  if (items.length !== seen.size)
    failures.push("llms.txt: a URL is listed twice");
  return failures;
}

/** The 404: the site's search, a link to Getting Started (/getting-started/), and nothing that names a URL the site does not have. */
function auditNotFound(html) {
  const failures = [
    ...auditControls(html, "404.html"),
    ...auditThemeControl(html, "404.html"),
    ...auditSoundControl(html, "404.html"),
    ...auditAura(html, "404.html", false),
    ...auditHeader(html, "404.html"),
    ...auditSvgs(html, "404.html"),
  ];
  const fail = (rule) => failures.push(`404.html: ${rule}`);
  // The 404 speaks git (phase 13): the heading is a git error line, which begins "fatal: " in git's own output.
  const heading = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/);
  if (!heading || !/^fatal: \S/.test(textOf(heading[1])))
    fail(
      'the heading is not a git error line (expected it to begin "fatal: ")',
    );
  if (tagsOf(html, "link").some((l) => l.rel === "canonical"))
    fail("has a canonical link, but /404/ is not a page of the site");
  if (
    tagsOf(html, "link").some((l) =>
      (l.rel ?? "").split(/\s+/).includes("describedby"),
    )
  )
    fail("has a describedby link, but /404/ is not a page of the site");
  if (/<script type="application\/ld\+json">/.test(html))
    fail("has JSON-LD (a BreadcrumbList would name /404/ as a page)");
  const toGettingStarted = [
    ...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g),
  ].some(
    ([, attrs, inner]) =>
      attributes(attrs).href === "/worktree/getting-started/" &&
      /getting started/i.test(textOf(inner)),
  );
  if (!toGettingStarted)
    fail('no link to Getting Started (href="/worktree/getting-started/")');
  return failures;
}

// The Dox page (#309 D6): the one page that is neither one of the 31 nor the 404.
const DOX_URL = `${ORIGIN}dox/`;
const DOX_TITLE = "Dox · @northguild/worktree";
/** The island's chunk, `DoxPage.<hash>.js`; the hive's stylesheet is told by what it holds, below. */
const isDoxChunk = (reference) => /(^|\/)DoxPage\.[^/]*$/.test(reference);

/** True when `html` loads Dox code: the island's chunk, however referenced, or the stylesheet that carries the hive. */
async function loadsDoxCode(html, dist) {
  if (await loadedUpFront(html, dist, isDoxChunk)) return true;
  if (/\bcomponent-url="[^"]*\/DoxPage\.[^"/]*"/.test(html)) return true;
  for (const { rel, href } of tagsOf(html, "link")) {
    if (rel !== "stylesheet" || !href) continue;
    try {
      if (
        (await readFile(fileOf(dist, href), "utf8")).includes("gmt-hive-shell")
      )
        return true;
    } catch {
      // A stylesheet that cannot be read cannot carry the hive.
    }
  }
  return false;
}

/** `/dox/`: not one of the 31 pages, so none of `auditPage`'s rules apply; these are its own. Returns failure rules. */
async function auditDox(dist) {
  const failures = [];
  const fail = (rule) => failures.push(`/dox/: ${rule}`);
  let html;
  try {
    html = await readFile(join(dist, "dox/index.html"), "utf8");
  } catch {
    fail("dox/index.html is missing from the build");
    return failures;
  }

  const robots = tagsOf(html, "meta").find((m) => m.name === "robots");
  if (!robots || !/\bnoindex\b/.test(robots.content ?? ""))
    fail(
      'no <meta name="robots" content="noindex">; the chat shell is kept out of search',
    );
  // The inline script that marks the document, in <head> before <body> parses; every layout override keys off it.
  if (!/<script\b[^>]*>[^<]*data-dox-shell/.test(html))
    fail("no inline script setting data-dox-shell");
  const islands = (html.match(/<astro-island\b/g) ?? []).length;
  if (islands !== 1)
    fail(`${islands} astro-island elements, expected exactly 1`);
  const title = html.match(/<title>([^<]*)<\/title>/)?.[1];
  if (title === undefined || decode(title) !== DOX_TITLE)
    fail(
      `title is "${title === undefined ? "(none)" : decode(title)}", expected "${DOX_TITLE}"`,
    );
  if (/<footer\b/.test(html))
    fail("renders a footer; the page is full-bleed and has none");

  // The header, the controls and the graphics are the site-wide rules, with the one difference that the page is the chat,
  // so its header's Dox link is the current page.
  for (const rule of auditShare(html, dist, "site")) fail(rule);
  failures.push(...auditHeader(html, "/dox/", { onDox: true }));
  failures.push(...auditControls(html, "/dox/"));
  failures.push(...auditSvgs(html, "/dox/"));
  const ids = new Map();
  for (const [, id] of html.matchAll(/\sid="([^"]*)"/g))
    ids.set(id, (ids.get(id) ?? 0) + 1);
  for (const [id, count] of ids)
    if (count > 1) fail(`id "${id}" appears ${count} times`);

  try {
    if ((await sitemapEntries(dist)).some(({ loc }) => loc === DOX_URL))
      fail("is listed in the sitemap; it is kept out");
  } catch {
    // auditSite reports an unreadable sitemap.
  }
  try {
    if ((await readFile(join(dist, "llms.txt"), "utf8")).includes(DOX_URL))
      fail("is listed in llms.txt; it is kept out");
  } catch {
    // auditLlms reports an unreadable llms.txt.
  }

  // Dox code ships on /dox/ alone: the chunk and the stylesheet are code-split into the island.
  const others = [
    ...PAGE_PATHS.map((p) => [label(p), pageFile(p)]),
    ["404.html", "404.html"],
  ];
  for (const [name, file] of others) {
    let other;
    try {
      other = await readFile(join(dist, file), "utf8");
    } catch {
      continue; // a missing page is its own rule's failure
    }
    if (await loadsDoxCode(other, dist))
      failures.push(`${name}: loads Dox code; only /dox/ may`);
  }
  return failures;
}

async function auditSite(dist) {
  const failures = [];

  try {
    const entries = await sitemapEntries(dist);
    const urls = entries.map((entry) => entry.loc).sort();
    const expected = PAGE_PATHS.map(pageUrl).sort();
    for (const url of expected)
      if (!urls.includes(url)) failures.push(`sitemap: ${url} is missing`);
    for (const url of urls)
      if (!expected.includes(url))
        failures.push(
          `sitemap: ${url} is not one of the ${expected.length} pages`,
        );
    if (urls.length !== new Set(urls).size)
      failures.push("sitemap: a URL is listed twice");
    failures.push(...(await lastmodFailures(dist, entries)));
  } catch (error) {
    failures.push(`sitemap: cannot be read (${error.message})`);
  }

  try {
    const notFound = await readFile(join(dist, "404.html"), "utf8");
    failures.push(...auditNotFound(notFound));
    for (const rule of [
      ...auditIcons(notFound, dist),
      ...auditShare(notFound, dist, "site"),
      ...auditTitle(notFound, { reportMissing: true }),
    ])
      failures.push(`404.html: ${rule}`);
    for (const rule of await auditHero(notFound, dist, false))
      failures.push(`404.html: ${rule}`);
    for (const rule of await auditEngine(notFound, dist))
      failures.push(`404.html: ${rule}`);
    for (const rule of auditEntranceMarkup(notFound, "404.html", false))
      failures.push(rule);
  } catch {
    failures.push("404.html is missing");
  }

  failures.push(...(await auditDox(dist)));
  failures.push(...(await cyanFindings(dist)));
  failures.push(...(await entranceCssFindings(dist)));
  failures.push(...(await auraCssFindings(dist)));
  failures.push(...(await chipHidingCssFindings(dist)));

  const heights = [];
  for (const file of await filesUnder(dist)) {
    if (!file.endsWith(".css")) continue;
    const height = tabMinHeightPx(await readFile(file, "utf8"));
    if (height !== undefined) heights.push(height);
  }
  if (heights.length === 0)
    failures.push(
      "tabs: no stylesheet sets a minimum height on [role=tab] (custom.css, plan #235 requirement 8)",
    );
  else if (Math.max(...heights) < MIN_TAB_HEIGHT_PX)
    failures.push(
      `tabs: minimum height is ${Math.max(...heights)}px, expected at least ${MIN_TAB_HEIGHT_PX}px`,
    );

  try {
    const root = await readFile(join(dist, "index.html"), "utf8");
    // D17: the root is a landing, a real page (finding 1: not a redirect) with a heading and the call to action.
    if (!/<h1\b[^>]*>[\s\S]*?\S[\s\S]*?<\/h1>/.test(root))
      failures.push("/ (root): the landing has no heading");
    const getStarted = [...root.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].some(
      ([, attrs, inner]) =>
        attributes(attrs).href === "/worktree/getting-started/" &&
        /^get started$/i.test(textOf(inner)),
    );
    if (!getStarted)
      failures.push(
        '/ (root): the landing has no "Get started" link to /worktree/getting-started/',
      );
    // Phase 15 (the user, 2026-11-04): the hero alone, with one action. The Install action and the Install and "Where
    // to next" sections are gone.
    const actions = [...root.matchAll(/<a\b([^>]*)>/g)].filter(([, attrs]) =>
      /(^|\s)sl-link-button(\s|$)/.test(attributes(attrs).class ?? ""),
    ).length;
    if (actions > 1)
      failures.push(
        `/ (root): the landing has ${actions} actions, expected only "Get started"`,
      );
    // The user, 2026-11-08: "we are missing an 'Ask Dox' button in the landing page", as gmt's landing has. Since #309 D2 it is
    // a link to /dox/ (the chat is a page), beside the one link action and not counted as a second: it is no
    // `sl-link-button`. A button of that name would be the drawer's.
    const askDoxLinks = [
      ...root.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g),
    ].filter(
      ([, attrs, inner]) =>
        attributes(attrs).href === DOX_HREF && /^ask dox$/i.test(textOf(inner)),
    );
    if (askDoxLinks.length !== 1)
      failures.push(
        `/ (root): the landing has ${askDoxLinks.length} "Ask Dox" links to ${DOX_HREF}, expected 1`,
      );
    if (
      [...root.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].some(
        ([, inner]) => /^ask dox$/i.test(textOf(inner)),
      )
    )
      failures.push(
        `/ (root): "Ask Dox" is a button; it must be a link to ${DOX_HREF}`,
      );
    const sections = (root.match(/<h2\b/g) ?? []).length;
    if (sections > 0)
      failures.push(
        `/ (root): the landing has ${sections} section(s) below the hero, expected the hero alone`,
      );
  } catch {
    // auditPage already reports the missing root.
  }

  for (const file of await filesUnder(dist)) {
    if ((await readFile(file, "utf8")).includes("shuding/nextra")) {
      failures.push(`${file.slice(dist.length + 1)}: contains shuding/nextra`);
    }
  }
  return failures;
}

// A file under `_astro/` is served `Cache-Control: immutable` for a year (docs/deploy/_headers), which is safe only if its
// name changes with its content: a dot-delimited hash of five or more characters before the extension. Five is the
// shortest the build emits (Expressive Code's `ec.0vx5m.js`); the longest names are Vite's eight (`common.xqO6OrSB.css`).
const HASHED_NAME = /\.[A-Za-z0-9_-]{5,}\.[^./]+$/;

async function hashedNameFailures(dist) {
  let files;
  try {
    files = await filesUnder(join(dist, "_astro"));
  } catch {
    return ["_astro/: cannot be read"];
  }
  return files
    .map((file) => file.slice(dist.length + 1))
    .filter((name) => !HASHED_NAME.test(name))
    .map(
      (name) =>
        `${name}: no hash of 5 or more characters in the name, but _astro/ is served immutable`,
    );
}

// Apple TN3156 (developer.apple.com/documentation/technotes/tn3156-create-rich-previews-for-messages): "The main
// resource located at the previewed link is limited to 1 MB." Read as 1 MiB = 1,048,576 bytes (plan 287, D10),
// uncompressed, the bytes on disk. TN3156 does not say whether its MB is 10^6 or 2^20 bytes.
export const PAGE_SIZE_LIMIT = 1024 * 1024;

async function pageSizeFailures(dist) {
  return (await filesUnder(dist))
    .filter((file) => /(^|\/)(index|404)\.html$/.test(file))
    .map((file) => ({
      name: file.slice(dist.length + 1),
      size: statSync(file).size,
    }))
    .filter(({ size }) => size > PAGE_SIZE_LIMIT)
    .map(
      ({ name, size }) =>
        `${name}: ${size} bytes, over the ${PAGE_SIZE_LIMIT}-byte page limit`,
    );
}

/** Every failed rule across the build in `dist`, one line each; an empty array is a pass. */
export async function auditDist(dist = DEFAULT_DIST, overrides = {}) {
  const options = {
    expectedDate: defaultExpectedDate,
    ...overrides,
  };
  const descriptions = new Map();
  const failures = [];
  for (const path of PAGE_PATHS)
    failures.push(...(await auditPage(path, dist, descriptions, options)));
  failures.push(...(await auditSite(dist)));
  failures.push(...(await auditLlms(dist, descriptions)));
  failures.push(...(await hashedNameFailures(dist)));
  failures.push(...(await pageSizeFailures(dist)));
  return failures;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const dist = resolve(process.argv[2] ?? DEFAULT_DIST);
  const failures = await auditDist(dist).catch((error) => [
    `cannot audit ${dist}: ${error.message}`,
  ]);
  if (failures.length > 0) {
    console.error(`audit-dist: ${failures.length} failure(s) in ${dist}`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
  }
  console.log(
    `audit-dist: ${PAGE_PATHS.length} pages and the site checks pass in ${dist}`,
  );
}
