/**
 * theme-contrast.mjs
 *
 * Measures the contrast of every foreground/background pair the site's theme puts on screen, in both themes, from the
 * CSS source: the vendored NorthGuild tokens, this site's own `theme.css` and the chat tokens in `globals.css`. A pair
 * names two CSS colour expressions (`var(--sl-color-text-accent)`, `color-mix(...)`); this file resolves them the way
 * a browser would for `:root` (dark) and for `[data-theme="light"]` (light), then applies the WCAG 2.2 relative-luminance
 * formula. Nothing is copied from the CSS by hand: change a mapping and the next run measures the new colour.
 *
 * Thresholds are WCAG 2.2's: 4.5:1 for text (SC 1.4.3) and 3:1 for controls, focus rings and the shapes that carry
 * meaning (SC 1.4.11). Decorative marks that carry no meaning (the sidebar's trunk and branch lines, hairlines) are
 * not measured: the meaning is in the markup, and the dots beside each entry, which are measured, mark the structure.
 *
 * Usage: node docs/scripts/theme-contrast.mjs   (prints the table; exits 1 when a pair is under its threshold)
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const STYLES = join(here, "../src/styles");
// Load order, as in astro.config.mjs `customCss`: later wins at equal specificity.
const SOURCE_FILES = [
  "northguild/tokens.css",
  "northguild/tokens-light.css",
  "theme.css",
  "globals.css",
  // The settings switch's own tokens (#352), which exist on every page, unlike the hero's `--leaf-*` (landing only).
  "../components/settings-control.css",
];

export const TEXT_MIN = 4.5; // WCAG 2.2 SC 1.4.3
export const NON_TEXT_MIN = 3; // WCAG 2.2 SC 1.4.11

// ---- reading the CSS ---------------------------------------------------------------------------------------

const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Splits at `separator` outside parentheses and quotes. */
function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const ch of text) {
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

/** The custom-property declarations of one rule body. Nested blocks are not expected in the files read here. */
function customProperties(body) {
  const found = [];
  for (const declaration of splitTopLevel(body, ";")) {
    const colon = declaration.indexOf(":");
    if (colon === -1) continue;
    const name = declaration.slice(0, colon).trim();
    if (!name.startsWith("--")) continue;
    found.push([
      name,
      declaration
        .slice(colon + 1)
        .replace(/\s+/g, " ")
        .trim(),
    ]);
  }
  return found;
}

/** Top-level `selector { body }` pairs, with `@theme inline` read as `:root` (Tailwind's token block). Other at-rules are skipped. */
function topLevelRules(css) {
  const rules = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open === -1) break;
    const prelude = css.slice(i, open).trim().replace(/^.*;/s, "").trim();
    let depth = 1;
    let j = open + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === "{") depth++;
      if (css[j] === "}") depth--;
      j++;
    }
    const body = css.slice(open + 1, j - 1);
    if (prelude === "@theme inline") rules.push([":root", body]);
    else if (!prelude.startsWith("@")) rules.push([prelude, body]);
    i = j;
  }
  return rules;
}

/** Every custom property that applies to `theme`, in cascade order: later declarations replace earlier ones. */
export function themeProperties(theme, files = SOURCE_FILES, dir = STYLES) {
  const properties = new Map();
  for (const file of files) {
    const css = stripComments(readFileSync(join(dir, file), "utf8"));
    for (const [selectors, body] of topLevelRules(css)) {
      const applies = selectors
        .split(",")
        .map((s) => s.trim())
        .some(
          (s) =>
            s === ":root" ||
            (theme === "light" && s === '[data-theme="light"]'),
        );
      if (!applies) continue;
      for (const [name, value] of customProperties(body))
        properties.set(name, value);
    }
  }
  return properties;
}

// ---- colour values -----------------------------------------------------------------------------------------

/** A colour as sRGB channels 0-255 and alpha 0-1. */
const color = (r, g, b, a = 1) => ({ r, g, b, a });

function parseHex(hex) {
  const h = hex.slice(1);
  const full = h.length <= 4 ? [...h].map((c) => c + c).join("") : h;
  const n = (k) => Number.parseInt(full.slice(k, k + 2), 16);
  return color(n(0), n(2), n(4), full.length === 8 ? n(6) / 255 : 1);
}

const percentage = (text) => Number.parseFloat(text) / 100;

/** `rgb()`/`rgba()` with commas or spaces and an optional `/ alpha`. */
function parseRgb(args) {
  const [channels, slashAlpha] = args.split("/").map((s) => s.trim());
  const parts = channels.split(/[\s,]+/).filter(Boolean);
  const alphaText = slashAlpha ?? parts[3];
  const alpha =
    alphaText === undefined
      ? 1
      : alphaText.endsWith("%")
        ? percentage(alphaText)
        : Number(alphaText);
  return color(Number(parts[0]), Number(parts[1]), Number(parts[2]), alpha);
}

/**
 * `color-mix(in srgb, A p%, B q%)` per CSS Color 5: missing percentages default so the pair sums to 100%, a pair
 * that sums to less scales the alpha, and the mix is premultiplied.
 */
function mix(args, resolve) {
  const [space, ...operands] = splitTopLevel(args, ",").map((s) => s.trim());
  if (space !== "in srgb")
    throw new Error(`color-mix: only "in srgb" is read, got "${space}"`);
  const parsed = operands.map((operand) => {
    const m = operand.match(/^(.*?)(?:\s+([\d.]+)%)?$/s);
    return {
      color: resolve(m[1].trim()),
      p: m[2] === undefined ? undefined : Number(m[2]) / 100,
    };
  });
  const [first, second] = parsed;
  if (first.p === undefined && second.p === undefined) first.p = second.p = 0.5;
  else if (first.p === undefined) first.p = 1 - second.p;
  else if (second.p === undefined) second.p = 1 - first.p;
  const total = first.p + second.p;
  const weights = parsed.map((x) => x.p / total);
  const alpha = weights.reduce((sum, w, k) => sum + w * parsed[k].color.a, 0);
  const channel = (key) =>
    alpha === 0
      ? 0
      : weights.reduce(
          (sum, w, k) => sum + w * parsed[k].color[key] * parsed[k].color.a,
          0,
        ) / alpha;
  return color(
    channel("r"),
    channel("g"),
    channel("b"),
    alpha * Math.min(total, 1),
  );
}

/** Resolves a CSS colour expression against `properties`; throws on anything it does not read, so a new form is noticed. */
export function resolveColor(value, properties, seen = []) {
  const text = value.trim();
  const again = (v) => resolveColor(v, properties, seen);
  if (text.startsWith("#")) return parseHex(text);
  if (text === "transparent") return color(0, 0, 0, 0);
  const fn = text.match(/^([\w-]+)\((.*)\)$/s);
  if (!fn) throw new Error(`cannot read colour "${text}"`);
  const [, name, args] = fn;
  if (name === "var") {
    const [property, ...fallback] = splitTopLevel(args, ",");
    const target = property.trim();
    if (seen.includes(target)) throw new Error(`var cycle at ${target}`);
    const next = properties.get(target);
    if (next !== undefined)
      return resolveColor(next, properties, [...seen, target]);
    if (fallback.length > 0) return again(fallback.join(","));
    throw new Error(`${target} is not defined`);
  }
  if (name === "rgb" || name === "rgba") return parseRgb(args);
  if (name === "color-mix") return mix(args, again);
  if (name === "brightness") {
    // brightness(<colour>, <factor>): the CSS filter on the backdrop, a per-channel multiply (not CSS syntax; a modelling helper).
    const [base, factor] = splitTopLevel(args, ",");
    const f = Number(resolveFactor(factor, properties));
    const c = again(base);
    return { ...c, r: c.r * f, g: c.g * f, b: c.b * f };
  }
  if (name === "color") {
    // color(from <origin> srgb r g b / <alpha>): the origin's own channels with a new alpha.
    const m = args.match(/^from\s+(.*)\s+srgb\s+r\s+g\s+b\s*\/\s*([\d.]+)$/s);
    if (!m) throw new Error(`cannot read colour "${text}"`);
    return { ...again(m[1]), a: Number(m[2]) };
  }
  throw new Error(`cannot read colour "${text}"`);
}

function resolveFactor(text, properties) {
  const t = text.trim();
  const m = t.match(/^var\((--[\w-]+)\)$/);
  return m ? resolveFactor(properties.get(m[1]) ?? "", properties) : t;
}

/** `top` painted over `below`. */
function over(top, below) {
  const a = top.a + below.a * (1 - top.a);
  const ch = (k) =>
    a === 0 ? 0 : (top[k] * top.a + below[k] * below.a * (1 - top.a)) / a;
  return color(ch("r"), ch("g"), ch("b"), a);
}

// ---- WCAG ---------------------------------------------------------------------------------------------------

/** Relative luminance, WCAG 2.2 "relative luminance" definition. */
export function luminance({ r, g, b }) {
  const lin = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** The WCAG contrast ratio of two opaque colours. */
export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// ---- the pairs ----------------------------------------------------------------------------------------------

// The header is northguild.dev's glass (the user's decision of 2026-11-04, "exact northguild.dev glass"): the glass tint over a
// backdrop that is blurred, saturated and darkened by `brightness()`. The user accepted that page text shows faintly, blurred,
// through the bar while scrolling, so the pairs are measured against the glass over the page background, not against
// full-strength text behind it.
const HEADER = [
  "var(--gmt-glass-tint)",
  "brightness(var(--sl-color-bg), var(--gmt-brightness))",
];
const PAGE = ["var(--sl-color-bg)"];
const SIDEBAR = ["var(--sl-color-bg-sidebar)"];
const RAISED = ["var(--gmt-surface-2)"];
const CHAT = ["var(--color-chat-bg)"];
const CHAT_RAISED = ["var(--color-chat-raised)"];
// A fill painted over the chat panel: the assistant bubble and the warning banners are translucent or tinted, so they are
// measured over the panel they sit on.
const onChat = (fill) => [fill, ...CHAT];
// The search dialog (search.css): the panel, the surface at 85%, over the page behind it, which the backdrop has washed
// with the scrim and darkened by `brightness()`, as the header's glass does. search.css declares the panel as
// `--search-panel` on <site-search>, which this script does not read, so it is spelled out here; change both together.
const SEARCH = [
  "color-mix(in srgb, var(--gmt-surface) 85%, transparent)",
  "var(--gmt-glass-scrim)",
  "brightness(var(--sl-color-bg), var(--gmt-brightness))",
];
const SEARCH_FIELD = ["var(--gmt-glass-tint-subtle)", ...SEARCH];
const SEARCH_HOVER = ["var(--gmt-accent-wash)", ...SEARCH];
const SEARCH_FOCUS = ["var(--sl-color-accent-low)"];

// The Dox page's hive (#309 phase 2; `src/styles/dox-hive.css`). The shell is `--gmt-void`; a turn's card is the role colour,
// the spring tier, at 5% over it; the composer panel is the glass tint; a warning is the signal fill. `dox-hive.css` states
// these as `color(from var(--gmt-hive-role) srgb r g b / 5%)` and so on, which this script does not read (custom properties
// declared on a class are not `:root`'s), so each is spelled out here with the same alpha as a decimal; change both together.
const HIVE = ["var(--gmt-void)"];
const HIVE_CARD = ["color(from var(--gmt-spring) srgb r g b / 0.05)", ...HIVE];
const HIVE_FIELD = ["var(--gmt-glass-tint)", ...HIVE];
const HIVE_WARNING = ["var(--gmt-signal-fill)", ...HIVE];
const HIVE_STRIP_BUTTON = ["var(--gmt-fill-subtle)", ...HIVE];
const HIVE_CODE = ["var(--gmt-code-bg)", ...HIVE_CARD];
const HIVE_PANEL = ["var(--gmt-surface-2)"];
// The control bar (#309 phase 8): `.gmt-hive-composer-footer` washes the form's glass with the spring tier, 12% at its top
// edge and 5% at its foot (the stronger end is measured, where ice-dim is nearest the wash); the chip and the badge lay
// `--gmt-fill-subtle` over that, `--gmt-fill-strong` on hover. The brain menu and the reset panel are `--gmt-surface-2`; a
// highlighted row is `--gmt-accent-wash` over it; the zone search is `--gmt-fill-subtle` over it. `dox-hive.css` states
// these as `color-mix(...)` on classes, which this script does not read, so each is spelled out; change both together.
const HIVE_BAR = [
  "color(from var(--gmt-spring) srgb r g b / 0.12)",
  ...HIVE_FIELD,
];
const HIVE_CHIP = ["var(--gmt-fill-subtle)", ...HIVE_BAR];
const HIVE_CHIP_HOVER = ["var(--gmt-fill-strong)", ...HIVE_BAR];
const HIVE_ROW = ["var(--gmt-accent-wash)", ...HIVE_PANEL];
const HIVE_ZONE_FIELD = ["var(--gmt-fill-subtle)", ...HIVE_PANEL];
const HIVE_ZONE_ROW = ["var(--gmt-accent-wash)", ...HIVE_ZONE_FIELD];

const text = (name, fg, bg) => ({ name, fg, bg, min: TEXT_MIN, kind: "text" });
const shape = (name, fg, bg) => ({
  name,
  fg,
  bg,
  min: NON_TEXT_MIN,
  kind: "non-text",
});

/** Each pair: `fg` (one expression, or {dark, light}) on `bg` (layers, top first, the last one opaque; or {dark, light} of layers). */
export const PAIRS = [
  text("body text on the page", "var(--sl-color-text)", PAGE),
  text("muted text on the page", "var(--sl-color-gray-3)", PAGE),
  text("muted text on the sidebar", "var(--sl-color-gray-3)", SIDEBAR),
  text("link text on the page", "var(--sl-color-text-accent)", PAGE),
  text("link text on the sidebar", "var(--sl-color-text-accent)", SIDEBAR),
  text("link text on a raised surface", "var(--sl-color-text-accent)", RAISED),
  text("header: NorthGuild wordmark", "var(--gmt-ice)", HEADER),
  // The CLI version beside " / worktree" (the user, 2026-11-04: "smaller font ... and probably gray"): muted text.
  text("header: the CLI version", "var(--sl-color-gray-3)", HEADER),
  text(
    'header: " / worktree" in the accent',
    "var(--sl-color-text-accent)",
    HEADER,
  ),
  text(
    "current sidebar entry (text on its fill)",
    "var(--sl-color-text-invert)",
    ["var(--sl-color-text-accent)"],
  ),
  text(
    "accent-high on accent-low (search hit, badge)",
    "var(--sl-color-accent-high)",
    ["var(--sl-color-accent-low)"],
  ),
  text("default badge (white on its fill)", "#ffffff", [
    "var(--sl-badge-default-bg)",
  ]),
  text("chat: text", "var(--color-chat-fg)", CHAT),
  text("chat: muted text", "var(--color-chat-muted)", CHAT),
  text("chat: muted text, raised", "var(--color-chat-muted)", CHAT_RAISED),
  text("chat: accent text", "var(--color-chat-accent-ink)", CHAT),
  text(
    "chat: accent text, raised",
    "var(--color-chat-accent-ink)",
    CHAT_RAISED,
  ),
  text("chat: text on the accent fill", "var(--color-chat-on-accent)", [
    "var(--color-chat-accent)",
  ]),
  text("chat: error text", "var(--color-chat-danger)", CHAT),
  // What the warning paints (ChatWarning).
  text(
    "chat: warning text on its wash",
    "var(--color-chat-warn-ink)",
    onChat("var(--color-chat-warn-wash)"),
  ),
  text(
    "chat: text on the failure wash",
    "var(--color-chat-fg)",
    onChat("var(--color-chat-danger-wash)"),
  ),
  shape("focus ring on the page", "var(--gmt-spring-ink)", PAGE),
  shape("focus ring on the sidebar", "var(--gmt-spring-ink)", SIDEBAR),
  shape("focus ring on a raised surface", "var(--gmt-spring-ink)", RAISED),
  shape("focus ring on the header", "var(--gmt-spring-ink)", HEADER),
  shape("focus ring in the chat", "var(--gmt-spring-ink)", CHAT),
  shape(
    "header: the heart, GitHub and Discord icons",
    "var(--sl-color-text-accent)",
    HEADER,
  ),
  // The settings gear's icon (#352, D1) is the same chip as the three links above: `.header-chip` in custom.css.
  shape("header: settings gear icon", "var(--sl-color-text-accent)", HEADER),
  // The landing entrance's colour pass (#266, D8; #352, D16) starts every chip (Dox, the heart, GitHub, Discord, the gear) in northguild.dev's
  // resting icon colour, --gmt-ice-dim (custom.css, "The landing header's entrance"); that is what shows for the first second.
  shape(
    "header: icons at the start of the colour pass",
    "var(--gmt-ice-dim)",
    HEADER,
  ),
  // The Dox link (#309 phase 4): the crystal in the header and the menu is the chip's icon colour, so it is measured as the
  // gear's is; the bar that marks /dox as the current page is the ink tier (a graphical object, 3:1).
  shape("header: Dox link icon", "var(--sl-color-text-accent)", HEADER),
  // The phone menu shows only below 50rem, where Starlight paints the sidebar pane `--sl-color-black` (the page void),
  // not `--sl-color-bg-sidebar`.
  shape("menu: Dox link icon", "var(--sl-color-text-accent)", PAGE),
  shape("header: Dox link, current page bar", "var(--gmt-spring-ink)", HEADER),
  // The settings panel (#352, D2, D3; settings-control.css): the panel is `--gmt-surface-2`. The switch is a pill (the track) with
  // a leaf for a knob. The track's edge is what tells a reader where the switch is; the leaf's edge is what shows its state (the
  // leaf's face, pale or deep, is a second cue and is too close to the track to carry 3:1 itself, so the edge is measured).
  // A dark theme shows the switch on (the leaf's deep face edged in the spring, over the green track) and a light theme off (the
  // pale face edged in #166534, over the grey track), so each theme is measured in the state it shows. settings-control.css
  // states the track as `color-mix(...)` on `:root`, which this script reads.
  shape(
    "settings: the switch's track edge on the panel",
    "var(--switch-track-edge)",
    RAISED,
  ),
  shape(
    "settings: the switch's leaf edge on its track",
    {
      dark: "var(--switch-leaf-edge-on)",
      light: "var(--switch-leaf-edge-off)",
    },
    {
      dark: ["var(--switch-track-on)", ...RAISED],
      light: ["var(--switch-track-off)", ...RAISED],
    },
  ),
  // The switches' focus ring (`input:focus-visible + svg .leaf-switch-track`, a thicker `--gmt-spring-ink` stroke on the Dark theme
  // and Aura switches): a focus indicator is a graphical object, 3:1 against what it sits on (WCAG 2.2 SC 1.4.11, Non-text Contrast), here the panel.
  shape(
    "settings: the switch's focus ring on the panel",
    "var(--gmt-spring-ink)",
    RAISED,
  ),
  // The volume row (#352 phase 5, D9; settings-control.css): the speaker and the stem the fader has grown are the spring tier
  // (`--stem-reached`, `--gmt-spring-ink` in light), the rail ahead of the stem is ice-dim at 70% (`--stem-rest`), each a
  // graphical object on the panel. The leaves are decoration: the stem's length says the level.
  shape(
    "settings: the mute speaker on the panel",
    "var(--stem-reached)",
    RAISED,
  ),
  shape(
    "settings: the reached stem on the panel",
    "var(--stem-reached)",
    RAISED,
  ),
  shape(
    "settings: the unreached rail on the panel",
    "var(--stem-rest)",
    RAISED,
  ),
  // The landing's "Ask Dox": white text and a currentColor border (Starlight's secondary LinkButton look) on the page.
  text("hero: Ask Dox text", "var(--sl-color-white)", PAGE),
  shape("hero: Ask Dox border", "var(--sl-color-white)", PAGE),
  shape("chat: accent fill on the panel", "var(--color-chat-accent)", CHAT),
  // The hive's text (§4.1 rows 8-11, 16-20): the strip, the turns, the waiting line, the warnings, the composer, the fine print.
  text("hive: environment badge, local", "var(--gmt-signal-ink)", HIVE),
  text("hive: environment badge, live", "var(--gmt-spring-ink)", HIVE),
  text("hive: the prompt line", "var(--gmt-ice)", HIVE),
  text("hive: code in the prompt line", "var(--gmt-spring-ink)", [
    "var(--gmt-code-bg)",
    ...HIVE,
  ]),
  text("hive: New chat", "var(--gmt-spring-ink)", HIVE_STRIP_BUTTON),
  text("hive: a role label (Dox, You)", "var(--gmt-spring-ink)", HIVE),
  text("hive: text in a turn's card", "var(--gmt-ice)", HIVE_CARD),
  text("hive: the waiting line", "var(--gmt-ice-dim)", HIVE_CARD),
  // Plan #309 Phase 5: the retrieval trace sits in the answer's card, and the status line on the empty page.
  text("hive: the retrieval trace", "var(--gmt-ice-dim)", HIVE_CARD),
  text("hive: the status line", "var(--gmt-ice-dim)", HIVE),
  text("hive: a link in an answer", "var(--gmt-spring-ink)", HIVE_CARD),
  text("hive: code in an answer", "var(--gmt-ice)", HIVE_CODE),
  text("hive: a heading in an answer", "var(--gmt-spring-ink)", HIVE_CARD),
  text("hive: inline code in an answer", "var(--gmt-spring-ink)", HIVE_CODE),
  text("hive: a quote in an answer", "var(--gmt-ice-dim)", [
    "var(--gmt-fill-subtle)",
    ...HIVE_CARD,
  ]),
  text("hive: a code block's language", "var(--gmt-ice-dim)", HIVE_CODE),
  text("hive: a code block's Copy", "var(--gmt-spring-ink)", HIVE_CODE),
  text("hive: a warning", "var(--gmt-signal-ink)", HIVE_WARNING),
  text("hive: a warning's Try again", "var(--gmt-signal-ink)", HIVE_WARNING),
  text("hive: typed text in the composer", "var(--gmt-ice)", HIVE_FIELD),
  text("hive: the composer's placeholder", "var(--gmt-ice-dim)", HIVE_FIELD),
  text(
    "hive: the remaining-characters count",
    "var(--gmt-ice-dim)",
    HIVE_FIELD,
  ),
  text("hive: the accuracy note", "var(--gmt-ice-dim)", HIVE),
  text("hive: the fine print's popup", "var(--gmt-ice-dim)", HIVE_PANEL),
  shape("hive: the crystal", "var(--gmt-spring)", HIVE),
  // The field's boundary is what tells a reader where to type (SC 1.4.11), so it is the muted text colour at 70%, not gmt's
  // spring hairline (`--gmt-border-strong`, 2.33:1 in dark and 1.44:1 in light, measured with the pair this replaced).
  shape(
    "hive: the composer's edge",
    "color-mix(in srgb, var(--gmt-ice-dim) 70%, transparent)",
    HIVE_FIELD,
  ),
  shape("hive: the send icon", "var(--gmt-spring-ink)", [
    "var(--gmt-fill-strong)",
    ...HIVE_FIELD,
  ]),
  shape("hive: the info icon", "var(--gmt-spring-ink)", HIVE_FIELD),
  shape("hive: a link's border in an answer", "var(--gmt-spring)", HIVE_CARD),
  shape("hive: the jump icon", "var(--gmt-spring-ink)", HIVE_PANEL),
  shape("hive: the focus ring on a card", "var(--gmt-spring-ink)", HIVE_CARD),
  shape(
    "hive: the focus ring on the composer",
    "var(--gmt-spring-ink)",
    HIVE_FIELD,
  ),
  // Plan #309 Phase 8: the control bar, the brain menu, the reset panel, the banner and the strip's clock. Earlier phases left
  // `--gmt-ice` and `--gmt-ice-dim` unmeasured on the fill tiers (the cards, the chip, the bar and their hover states).
  text("hive: the strip's clock", "var(--gmt-spring-ink)", HIVE),
  text("hive: ice on the subtle fill", "var(--gmt-ice)", HIVE_STRIP_BUTTON),
  text(
    "hive: ice-dim on the subtle fill",
    "var(--gmt-ice-dim)",
    HIVE_STRIP_BUTTON,
  ),
  text("hive: ice on the strong fill", "var(--gmt-ice)", [
    "var(--gmt-fill-strong)",
    ...HIVE,
  ]),
  text("hive: ice-dim on the strong fill", "var(--gmt-ice-dim)", [
    "var(--gmt-fill-strong)",
    ...HIVE,
  ]),
  text("hive: the badge and the chip at rest", "var(--gmt-ice-dim)", HIVE_CHIP),
  text(
    "hive: the badge and the chip on hover",
    "var(--gmt-ice)",
    HIVE_CHIP_HOVER,
  ),
  text("hive: the badge's brain name", "var(--gmt-spring-ink)", HIVE_CHIP),
  text(
    "hive: the badge's brain name on hover",
    "var(--gmt-spring-ink)",
    HIVE_CHIP_HOVER,
  ),
  text("hive: the chip's glyph", "var(--gmt-spring-ink)", HIVE_CHIP),
  text("hive: the menu's and the panel's text", "var(--gmt-ice)", HIVE_PANEL),
  text(
    "hive: the menu's and the panel's muted text",
    "var(--gmt-ice-dim)",
    HIVE_PANEL,
  ),
  text(
    "hive: a provider heading, the checked brain, the current zone",
    "var(--gmt-spring-ink)",
    HIVE_PANEL,
  ),
  text("hive: a highlighted row", "var(--gmt-ice)", HIVE_ROW),
  text("hive: a highlighted row's meta", "var(--gmt-ice-dim)", HIVE_ROW),
  text(
    "hive: a highlighted or checked row's ink",
    "var(--gmt-spring-ink)",
    HIVE_ROW,
  ),
  text("hive: the zone search's typed text", "var(--gmt-ice)", HIVE_ZONE_FIELD),
  text(
    "hive: the zone search's placeholder and empty note",
    "var(--gmt-ice-dim)",
    HIVE_ZONE_FIELD,
  ),
  text("hive: a zone in the list", "var(--gmt-ice)", HIVE_ZONE_FIELD),
  text(
    "hive: a zone highlighted or current",
    "var(--gmt-spring-ink)",
    HIVE_ZONE_ROW,
  ),
  text("hive: the panel's call link", "var(--gmt-ice-dim)", HIVE_PANEL),
  text("hive: the out-of-budget banner", "var(--gmt-signal-ink)", HIVE_WARNING),
  shape("hive: a selected format radio", "var(--gmt-spring-ink)", HIVE_PANEL),
  shape("hive: the checked brain's dot", "var(--gmt-spring-ink)", HIVE_ROW),
  shape(
    "hive: the focus ring in the menu and the panel",
    "var(--gmt-spring-ink)",
    HIVE_PANEL,
  ),
  shape(
    "hive: the focused zone search's edge",
    "var(--gmt-spring-ink)",
    HIVE_ZONE_FIELD,
  ),
  shape(
    "hive: the focus ring on the chip and the badge",
    "var(--gmt-spring-ink)",
    HIVE_CHIP,
  ),
  text("search: typed text in the field", "var(--gmt-ice)", SEARCH_FIELD),
  text("search: the field's placeholder", "var(--gmt-ice-dim)", SEARCH_FIELD),
  text("search: a result's title", "var(--gmt-ice)", SEARCH),
  text("search: a result's excerpt", "var(--gmt-ice-dim)", SEARCH),
  text("search: a hit", "var(--sl-color-text-accent)", SEARCH),
  text(
    "search: an excerpt under the pointer",
    "var(--gmt-ice-dim)",
    SEARCH_HOVER,
  ),
  text(
    "search: a hit under the pointer",
    "var(--sl-color-text-accent)",
    SEARCH_HOVER,
  ),
  text("search: a focused result's title", "var(--gmt-ice)", SEARCH_FOCUS),
  text(
    "search: a focused result's excerpt",
    "var(--gmt-ice-dim)",
    SEARCH_FOCUS,
  ),
  shape("search: the field's edge at rest", "var(--gmt-ice-dim)", SEARCH),
  shape("search: the focused field's ring", "var(--gmt-spring-ink)", SEARCH),
  shape(
    "search: a focused result's ring",
    "var(--gmt-spring-ink)",
    SEARCH_FOCUS,
  ),
  shape("search: a result's commit dot", "var(--gmt-spring-ink)", SEARCH),
  shape("scrollbar thumb on the page", "var(--site-scrollbar-thumb)", PAGE),
  shape(
    "scrollbar thumb on the sidebar",
    "var(--site-scrollbar-thumb)",
    SIDEBAR,
  ),
  shape(
    "scrollbar thumb on a raised surface",
    "var(--site-scrollbar-thumb)",
    RAISED,
  ),
  shape(
    "scrollbar thumb in the search dialog",
    "var(--site-scrollbar-thumb)",
    SEARCH,
  ),
  shape("scrollbar thumb in the chat", "var(--site-scrollbar-thumb)", CHAT),
  shape(
    "code block: active tab indicator on the frame",
    { dark: "var(--sl-color-accent-high)", light: "var(--sl-color-accent)" },
    ["var(--sl-color-gray-6)"],
  ),
  shape(
    "sidebar graph: commit dot and HEAD dot",
    "var(--gmt-spring-ink)",
    SIDEBAR,
  ),
  shape(
    "list leaf and branch tip, link underline",
    "var(--gmt-spring-ink)",
    PAGE,
  ),
  // custom.css, "Leaves": a nested item's leaf, the parent's tint made translucent.
  shape(
    "nested list leaf on the page",
    "color-mix(in srgb, var(--gmt-spring-ink) 65%, transparent)",
    PAGE,
  ),
];

function surface(layers, properties) {
  return layers
    .map((layer) => resolveColor(layer, properties))
    .reduceRight((below, top) => over(top, below));
}

/** The ratio of every pair in `theme`, as { name, ratio, min, kind }. */
export function measure(
  theme,
  pairs = PAIRS,
  properties = themeProperties(theme),
) {
  return pairs.map((pair) => {
    const expression = typeof pair.fg === "string" ? pair.fg : pair.fg[theme];
    const layers = Array.isArray(pair.bg) ? pair.bg : pair.bg[theme];
    const background = surface(layers, properties);
    if (background.a !== 1)
      throw new Error(`${pair.name}: the background is not opaque`);
    const foreground = over(resolveColor(expression, properties), background);
    return {
      name: pair.name,
      ratio: contrastRatio(foreground, background),
      min: pair.min,
      kind: pair.kind,
    };
  });
}

function report() {
  const dark = measure("dark");
  const light = measure("light");
  const cell = (m) => `${m.ratio.toFixed(2)}${m.ratio >= m.min ? "" : " FAIL"}`;
  const width = Math.max(...PAIRS.map((p) => p.name.length));
  console.log(`${"pair".padEnd(width)}  need   dark         light`);
  for (const [k, d] of dark.entries())
    console.log(
      `${d.name.padEnd(width)}  ${String(d.min).padEnd(4)}   ${cell(d).padEnd(12)} ${cell(light[k])}`,
    );
  const failed = [...dark, ...light].filter((m) => m.ratio < m.min);
  if (failed.length > 0) {
    console.error(
      `theme-contrast: ${failed.length} pair(s) under their threshold`,
    );
    process.exit(1);
  }
  console.log(`theme-contrast: ${PAIRS.length} pairs pass in both themes`);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  report();
