// Draws the art of the share cards: the dark ground, the hero's branch graph as leaf-sized
// particles, and a bevelled panel where a card's text sits. 1200 by 630, no text. Writes
// docs/src/assets/og-art.png, which the card renderer (docs/src/lib/og-art.ts) draws its text over.
//
// Why it is made this way:
// - A link-preview app may cut the 630-pixel square from the middle of a card (x 285 to 915), so
//   the graph and the panel stay inside that square with a margin. Nothing here is read outside it.
// - WhatsApp loads no preview image over 300 KB, so the art is a palette PNG under 307,200 bytes.
// - The graph is the hero's own: buildTargets (docs/src/hero/targets.ts) with a seeded random
//   source, so the same picture comes out on every run (the same bytes, on one machine: the PNG's
//   deflate differs by CPU, so build-og-art.test.mjs compares the committed file's pixels).
// - Colours are the theme's tokens (docs/src/styles/northguild/tokens.css) as RGB triples, because
//   a canvas takes numbers and not CSS variables. build-og-art.test.mjs checks they still match.
//
// Run: node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON docs/scripts/build-og-art.mjs   (by hand, never in the build; needs sharp and
// canvaskit-wasm, both docs dev dependencies, and Node's type stripping for targets.ts). It prints
// the WCAG contrast of the text colours against the brightest pixel behind the text, and exits
// non-zero below 4.5:1 without writing anything.

import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import CanvasKitInit from "canvaskit-wasm";
import sharp from "sharp";
import { buildTargets } from "../src/hero/targets.ts";
import { luminance } from "./theme-contrast.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

export const OUT = resolve(here, "../src/assets/og-art.png");
export const WIDTH = 1200;
export const HEIGHT = 630;
/** The square a link-preview app cuts from the middle of the card (x 285 to 915). */
export const SAFE = { left: 285, right: 915 };
/** What stays clear of the square's edge, for everything this script draws. */
export const MARGIN = 28;
/** WhatsApp skips a preview image over 300 KB. */
export const MAX_BYTES = 307_200;
/** WCAG 2.2, SC 1.4.3: text is at least 4.5:1 against what is behind it. */
export const MIN_CONTRAST = 4.5;

/**
 * The theme's tokens (--gmt-*) and the hero's leaf greens (--leaf-*, dark theme, in
 * docs/src/components/HeroLeaves.astro), as RGB triples. The accent is spring green, not gmt's cyan (D17).
 */
export const COLORS = {
  void: [3, 8, 12],
  spring: [74, 222, 128],
  ice: [207, 234, 242],
  iceDim: [152, 178, 190],
  leaf2: [34, 197, 94],
  leaf3: [134, 239, 172],
  leaf4: [22, 163, 74],
  leaf5: [52, 211, 153],
  leaf6: [190, 242, 100],
};

/** The text colours a card uses: the theme's light text and its muted text. */
export const TEXT_COLORS = { ice: COLORS.ice, iceDim: COLORS.iceDim };

/** The hero's graph: how many particles, drawn into a box this tall. */
const PARTICLES = 3600;
const GRAPH_HEIGHT = HEIGHT - 2 * 36;
export const GRAPH_SCALE = GRAPH_HEIGHT / 470;
export const SEED = 20261129;

/**
 * The panel the text sits on: four straight sides and four 45-degree cuts (the theme's
 * `corner-shape: bevel`, enlarged to read at card size), inside the square less a margin.
 */
export const PANEL = {
  x: SAFE.left + MARGIN,
  y: 175,
  w: SAFE.right - SAFE.left - 2 * MARGIN,
  h: 280,
  bevel: 26,
};
/** The wash over what is behind the panel: nearly opaque, so the text stays legible over the graph. */
const WASH_ALPHA = 0.9;
/** Where the text sits: the panel less a padding, the region the contrast is measured over. */
const TEXT_PAD = 28;
export const TEXT_BOX = {
  x: PANEL.x + TEXT_PAD,
  y: PANEL.y + TEXT_PAD,
  w: PANEL.w - 2 * TEXT_PAD,
  h: PANEL.h - 2 * TEXT_PAD,
};

/** A small seeded generator (mulberry32), so the graph is the same on every run. */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toColor(CanvasKit, [r, g, b], alpha = 1) {
  return CanvasKit.Color(r, g, b, alpha);
}

/** The graph's leaves: x, y, radius and colour, in card pixels, centred on the square. */
export function leaves(random) {
  const isShape = new Uint8Array(PARTICLES).fill(1);
  const { graphX, graphY } = buildTargets({
    count: PARTICLES,
    isShape,
    joinsLeaf: new Uint8Array(PARTICLES),
    // The design box is 380 by 470; the scale fits its height into GRAPH_HEIGHT.
    scale: GRAPH_SCALE,
    random,
  });
  // The design box is not symmetric, so centre the graph's own extent on the square.
  const centre =
    (SAFE.left + SAFE.right) / 2 -
    (Math.min(...graphX) + Math.max(...graphX)) / 2;
  // The hero's six greens, the most common first (leaf 1 is the site's spring).
  const palette = [
    COLORS.spring,
    COLORS.spring,
    COLORS.spring,
    COLORS.leaf2,
    COLORS.leaf2,
    COLORS.leaf3,
    COLORS.leaf4,
    COLORS.leaf5,
    COLORS.leaf6,
  ];
  return Array.from({ length: PARTICLES }, (_, i) => ({
    x: centre + graphX[i],
    // buildTargets returns y up; a canvas is y down.
    y: HEIGHT / 2 - graphY[i],
    r: 1.4 + random() * 1.6,
    color: palette[Math.floor(random() * palette.length)],
    alpha: 0.45 + random() * 0.5,
  }));
}

function bevelledPath(CanvasKit, { x, y, w, h, bevel }) {
  const r = x + w;
  const b = y + h;
  return CanvasKit.Path.MakeFromSVGString(
    [
      `M${x + bevel} ${y}`,
      `L${r - bevel} ${y}`,
      `L${r} ${y + bevel}`,
      `L${r} ${b - bevel}`,
      `L${r - bevel} ${b}`,
      `L${x + bevel} ${b}`,
      `L${x} ${b - bevel}`,
      `L${x} ${y + bevel}`,
      "Z",
    ].join(" "),
  );
}

/** The contrast of `color` against the brightest pixel inside `box` of an RGBA buffer. */
export function worstContrast(pixels, box, color) {
  let brightest = 0;
  for (let y = Math.floor(box.y); y < Math.ceil(box.y + box.h); y++) {
    for (let x = Math.floor(box.x); x < Math.ceil(box.x + box.w); x++) {
      const i = (y * WIDTH + x) * 4;
      brightest = Math.max(
        brightest,
        luminance({ r: pixels[i], g: pixels[i + 1], b: pixels[i + 2] }),
      );
    }
  }
  const [r, g, b] = color;
  return (luminance({ r, g, b }) + 0.05) / (brightest + 0.05);
}

/**
 * Draws the art. Returns the palette PNG's bytes, the contrast of each text colour, and the
 * horizontal extent of what was drawn (the graph's leaves, and the panel).
 */
export async function drawArt() {
  const CanvasKit = await CanvasKitInit({
    locateFile: (file) => require.resolve(`canvaskit-wasm/bin/${file}`),
  });
  const surface = CanvasKit.MakeSurface(WIDTH, HEIGHT);
  if (!surface) throw new Error("CanvasKit could not make a surface");
  const canvas = surface.getCanvas();
  canvas.clear(toColor(CanvasKit, COLORS.void));

  const all = leaves(seededRandom(SEED));
  const paint = new CanvasKit.Paint();
  paint.setAntiAlias(true);
  for (const leaf of all) {
    paint.setColor(toColor(CanvasKit, leaf.color, leaf.alpha));
    canvas.drawCircle(leaf.x, leaf.y, leaf.r, paint);
  }
  const graph = {
    left: Math.min(...all.map((l) => l.x - l.r)),
    right: Math.max(...all.map((l) => l.x + l.r)),
  };

  // The panel: a wash, a faint spring edge (--gmt-border is spring at 18%), as .gmt-glass draws its bevelled box.
  const panel = bevelledPath(CanvasKit, PANEL);
  paint.setColor(toColor(CanvasKit, COLORS.void, WASH_ALPHA));
  canvas.drawPath(panel, paint);
  paint.setStyle(CanvasKit.PaintStyle.Stroke);
  paint.setStrokeWidth(1.5);
  paint.setStrokeJoin(CanvasKit.StrokeJoin.Miter);
  paint.setColor(toColor(CanvasKit, COLORS.spring, 0.18));
  canvas.drawPath(panel, paint);
  panel.delete();
  paint.delete();

  const pixels = canvas.readPixels(0, 0, {
    width: WIDTH,
    height: HEIGHT,
    colorType: CanvasKit.ColorType.RGBA_8888,
    alphaType: CanvasKit.AlphaType.Unpremul,
    colorSpace: CanvasKit.ColorSpace.SRGB,
  });
  surface.dispose();
  if (!pixels) throw new Error("CanvasKit could not read the pixels back");
  const rgba = Uint8Array.from(pixels);

  const contrast = Object.fromEntries(
    Object.entries(TEXT_COLORS).map(([name, color]) => [
      name,
      worstContrast(rgba, TEXT_BOX, color),
    ]),
  );
  const png = await sharp(rgba, {
    raw: { width: WIDTH, height: HEIGHT, channels: 4 },
  })
    .removeAlpha()
    .png({
      palette: true,
      quality: 100,
      effort: 1,
      dither: 0,
      compressionLevel: 9,
    })
    .toBuffer();
  return {
    png,
    contrast,
    graph,
    panel: { left: PANEL.x, right: PANEL.x + PANEL.w },
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { png, contrast, graph, panel } = await drawArt();
  console.log(
    `contrast against the brightest pixel behind the text: ice ${contrast.ice.toFixed(2)}:1, ice-dim ${contrast.iceDim.toFixed(2)}:1`,
  );
  console.log(
    `graph x ${graph.left.toFixed(0)}..${graph.right.toFixed(0)}, panel x ${panel.left}..${panel.right} (safe square ${SAFE.left}..${SAFE.right})`,
  );
  const failed = Object.values(contrast).some((c) => c < MIN_CONTRAST);
  if (failed || png.length > MAX_BYTES) {
    console.error(
      failed
        ? `a text colour falls below ${MIN_CONTRAST}:1; nothing written`
        : `${png.length} bytes is over ${MAX_BYTES}; nothing written`,
    );
    process.exit(1);
  }
  writeFileSync(OUT, png);
  console.log(`wrote ${OUT} (${png.length} bytes)`);
}
