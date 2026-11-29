// @vitest-environment node

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { HEAD } from "../src/hero/geometry.ts";
import { BOX } from "../src/lib/og-art.ts";
import {
  COLORS,
  drawArt,
  GRAPH_SCALE,
  HEIGHT,
  leaves,
  MARGIN,
  MAX_BYTES,
  MIN_CONTRAST,
  OUT,
  SAFE,
  SEED,
  seededRandom,
  TEXT_BOX,
  WIDTH,
} from "./build-og-art.mjs";
import { resolveColor, themeProperties } from "./theme-contrast.mjs";

// Oracles, none of them from this script: the card is 1200 x 630 and the safe square is x 285..915 (the
// issue's own figures), WhatsApp skips a preview over 300 KB = 307,200 bytes (the issue), text is at
// least 4.5:1 (WCAG 2.2 AA), and a PNG's IHDR puts the width at byte 16, the height at 20 and the
// colour type at 25, where colour type 3 is a palette (the PNG spec, ISO/IEC 15948 section 11.2.2).
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

describe("the card art", () => {
  let first;
  let second;
  beforeAll(async () => {
    first = await drawArt();
    second = await drawArt();
  }, 60_000);

  it("is the same bytes on two runs", () => {
    expect(Buffer.compare(first.png, second.png)).toBe(0);
  });

  it("is a 1200 x 630 palette PNG", () => {
    expect([...first.png.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    expect(first.png.readUInt32BE(16)).toBe(1200);
    expect(first.png.readUInt32BE(20)).toBe(630);
    expect(first.png[25]).toBe(3);
    expect([WIDTH, HEIGHT]).toEqual([1200, 630]);
  });

  it("is at most 307,200 bytes", () => {
    expect(MAX_BYTES).toBe(307_200);
    expect(first.png.length).toBeLessThanOrEqual(307_200);
  });

  it("keeps the graph and the panel inside x 285..915 with a margin", () => {
    expect([SAFE.left, SAFE.right]).toEqual([285, 915]);
    expect(MARGIN).toBe(28);
    for (const { left, right } of [first.graph, first.panel]) {
      expect(left).toBeGreaterThanOrEqual(285 + 28);
      expect(right).toBeLessThanOrEqual(915 - 28);
    }
  });

  it("leaves the text at least 4.5:1 against the brightest pixel behind it", () => {
    expect(MIN_CONTRAST).toBe(4.5);
    for (const value of Object.values(first.contrast)) {
      expect(value).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("draws HEAD's ring at the top, above the trunk's foot (geometry's y is down)", () => {
    // HEAD.at is y -150 in geometry's y-down box, so the card's y is the middle row less 150 scaled.
    const headY = HEIGHT / 2 + HEAD.at[1] * GRAPH_SCALE;
    const all = leaves(seededRandom(SEED));
    const reach = HEAD.outer * GRAPH_SCALE;
    // HEAD's ring is the dense cluster right of the trunk at that height; drawn upside down it would be at the foot.
    const atHead = all.filter(
      (l) => l.x > 610 && Math.abs(l.y - headY) < reach,
    );
    expect(atHead.length).toBeGreaterThan(100);
  });

  it("is the picture the script commits", async () => {
    // Pixels, not bytes: sharp's zlib-ng deflates differently by CPU, so the same picture is 24,604
    // bytes on darwin-arm64 and 24,603 on linux-x64 (CI). Decoded, the two are identical.
    const pixels = (png) => sharp(png).removeAlpha().raw().toBuffer();
    const [committed, drawn] = await Promise.all([
      pixels(readFileSync(OUT)),
      pixels(first.png),
    ]);
    expect(Buffer.compare(committed, drawn)).toBe(0);
  });
});

describe("the renderer's text box", () => {
  // The renderer (src/lib/og-art.ts) lays the text out in its own copy of TEXT_BOX. The contrast this
  // script measures holds only inside TEXT_BOX, so a panel moved here without the renderer following
  // would put the text over ground nobody measured.
  it("is the box whose contrast the art was measured over", () => {
    expect(BOX).toEqual(TEXT_BOX);
  });
});

describe("the leaf greens", () => {
  // The hero's palette is in HeroLeaves.astro (:root, the dark theme), not in tokens.css.
  const astro = readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../src/components/HeroLeaves.astro",
    ),
    "utf8",
  );
  it.each([
    ["leaf2", "--leaf-2"],
    ["leaf3", "--leaf-3"],
    ["leaf4", "--leaf-4"],
    ["leaf5", "--leaf-5"],
    ["leaf6", "--leaf-6"],
  ])("%s is the hero's %s", (name, prop) => {
    const hex = astro.match(new RegExp(`${prop}: (#[0-9a-f]{6})`))?.[1];
    expect(hex).toBeDefined();
    const { r, g, b } = resolveColor(hex, new Map());
    expect(COLORS[name]).toEqual([r, g, b]);
  });
});

describe("the colours", () => {
  // The tokens are in tokens.css; the script holds them as numbers because a canvas takes numbers.
  const properties = themeProperties("dark");
  it.each([
    ["void", "--gmt-void"],
    ["spring", "--gmt-spring"],
    ["ice", "--gmt-ice"],
    ["iceDim", "--gmt-ice-dim"],
  ])("%s is the theme's %s", (name, token) => {
    const { r, g, b } = resolveColor(`var(${token})`, properties);
    expect(COLORS[name]).toEqual([r, g, b]);
  });
});
