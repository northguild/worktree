/**
 * Draws a share card: the committed art (`src/assets/og-art.png`, made by `scripts/build-og-art.mjs`)
 * with the card's text centred on its panel, as a palette PNG under 300 KB. Michroma only (D8).
 *
 * Why it is made this way:
 * - A link-preview app may cut the 630-pixel square from the middle of the card (x 285 to 915), so the
 *   text sits in the art's `TEXT_BOX` (x 341..859, y 203..427): inside the square less a 28-pixel margin
 *   (x 313..887) and inside the region whose contrast the art script measured, so the 4.5:1 it reports
 *   holds where the text lands.
 * - A title takes the largest size that fits two lines and throws when even the smallest does not;
 *   nothing is ever shortened with an ellipsis.
 * - Paths are relative to `docs/`, where the build and the tests run.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { FontMgr, Image, Paragraph } from "canvaskit-wasm";
import sharp from "sharp";
import { getCanvasKit } from "./og-canvaskit";

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;
/**
 * The region the art's contrast was measured over (`TEXT_BOX` in `scripts/build-og-art.mjs`), copied as
 * numbers so the build does not load the art script; `build-og-art.test.mjs` fails when the two differ.
 */
export const BOX = { x: 341, y: 203, w: 518, h: 224 };

/** `--gmt-ice`, the title, and `--gmt-ice-dim`, the site card's line (docs/src/styles/northguild/tokens.css). */
const ICE: [number, number, number] = [207, 234, 242];
const ICE_DIM: [number, number, number] = [152, 178, 190];

/** A page title's largest size; it shrinks one pixel at a time until it takes two lines at most. */
const TITLE_MAX = 40;
const TITLE_MIN = 14;
/** The site card's "worktree" (one line) and its line under it (two lines at most). */
const SITE_NAME_MAX = 64;
const SITE_NAME_MIN = 40;
const LINE_MAX = 24;
const LINE_MIN = 14;
const GAP = 22;

/** A share card: the site card has a name and a line; a page card is its title alone. */
export type OgCard =
  | { kind: "site"; line: string }
  | { kind: "page"; title: string };

/** Where one block of text lands, in card pixels (the box of its longest line). */
export interface OgBox {
  x: number;
  y: number;
  width: number;
  height: number;
  color: "ice" | "iceDim";
}

export interface OgLayout {
  /** The text, blocks joined by a newline. */
  text: string;
  boxes: OgBox[];
  /** The lines the title takes. */
  titleLines: number;
  /** The title's font size. */
  titleSize: number;
}

const bytes = (path: string) => readFileSync(resolve(process.cwd(), path));
/** A file's bytes as the exact `ArrayBuffer` CanvasKit's font loader takes. */
const toArrayBuffer = (file: Uint8Array): ArrayBuffer =>
  file.buffer.slice(
    file.byteOffset,
    file.byteOffset + file.byteLength,
  ) as ArrayBuffer;

/** The font and the art, loaded once; every card shares them. */
let shared:
  | {
      CanvasKit: Awaited<ReturnType<typeof getCanvasKit>>;
      fontMgr: FontMgr;
      art: Image;
    }
  | undefined;
async function load() {
  if (shared) return shared;
  const CanvasKit = await getCanvasKit();
  const fontMgr = CanvasKit.FontMgr.FromData(
    toArrayBuffer(bytes("src/assets/og-fonts/Michroma-Regular.ttf")),
  );
  if (!fontMgr) throw new Error("cannot load the card font");
  const art = CanvasKit.MakeImageFromEncoded(bytes("src/assets/og-art.png"));
  if (!art) throw new Error("cannot decode the card art");
  shared = { CanvasKit, fontMgr, art };
  return shared;
}

/** The text blocks of a card, each with the largest size that fits and the colour it is drawn in. */
async function laidOut(card: OgCard) {
  const { CanvasKit, fontMgr } = await load();
  const paragraph = (
    text: string,
    size: number,
    color: number[],
  ): Paragraph => {
    const style = new CanvasKit.ParagraphStyle({
      textAlign: CanvasKit.TextAlign.Center,
      textStyle: {
        color: CanvasKit.Color(color[0], color[1], color[2]),
        fontFamilies: ["Michroma"],
        fontSize: size,
        heightMultiplier: 1.25,
      },
    });
    const builder = CanvasKit.ParagraphBuilder.Make(style, fontMgr);
    builder.addText(text);
    const built = builder.build();
    builder.delete();
    built.layout(BOX.w);
    return built;
  };
  /** The largest size from `max` down to `min` at which the text fits `lines` lines inside the box. */
  const largestFitting = (
    text: string,
    max: number,
    min: number,
    lines: number,
    color: number[],
  ) => {
    for (let size = max; size >= min; size--) {
      const p = paragraph(text, size, color);
      if (p.getLineMetrics().length <= lines && p.getLongestLine() <= BOX.w) {
        return { p, size };
      }
      p.delete();
    }
    throw new Error(
      `share card text does not fit ${lines} line${lines === 1 ? "" : "s"} at ${min}px: ${text}`,
    );
  };

  const blocks =
    card.kind === "site"
      ? [
          {
            ...largestFitting("worktree", SITE_NAME_MAX, SITE_NAME_MIN, 1, ICE),
            color: "ice" as const,
          },
          {
            ...largestFitting(card.line, LINE_MAX, LINE_MIN, 2, ICE_DIM),
            color: "iceDim" as const,
          },
        ]
      : [
          {
            ...largestFitting(card.title, TITLE_MAX, TITLE_MIN, 2, ICE),
            color: "ice" as const,
          },
        ];
  const height =
    blocks.reduce((sum, b) => sum + b.p.getHeight(), 0) +
    GAP * (blocks.length - 1);
  if (height > BOX.h) {
    for (const b of blocks) b.p.delete();
    throw new Error(
      `share card text is ${Math.round(height)}px tall, over the ${BOX.h}px box: ${JSON.stringify(card)}`,
    );
  }
  let y = BOX.y + (BOX.h - height) / 2;
  const placed = blocks.map((b) => {
    const width = b.p.getLongestLine();
    const at = {
      p: b.p,
      y,
      box: {
        x: BOX.x + (BOX.w - width) / 2,
        y,
        width,
        height: b.p.getHeight(),
        color: b.color,
      } satisfies OgBox,
    };
    y += b.p.getHeight() + GAP;
    return at;
  });
  const layout: OgLayout = {
    text: card.kind === "site" ? `worktree\n${card.line}` : card.title,
    boxes: placed.map((b) => b.box),
    titleLines: blocks[0].p.getLineMetrics().length,
    titleSize: blocks[0].size,
  };
  return { layout, placed };
}

/** Lays a card's text out and returns where it lands. Draws nothing. */
export async function placeCard(card: OgCard): Promise<OgLayout> {
  const { layout, placed } = await laidOut(card);
  for (const b of placed) b.p.delete();
  return layout;
}

/**
 * The card as the route serves it: the art with the text over it, as a palette PNG. 256 colours hold the
 * art and the anti-aliased text; no dithering, which costs bytes and the art has none.
 */
export async function renderCard(card: OgCard): Promise<Uint8Array> {
  const { CanvasKit, art } = await load();
  const { placed } = await laidOut(card);
  const surface = CanvasKit.MakeSurface(OG_WIDTH, OG_HEIGHT);
  if (!surface) throw new Error("cannot make a surface");
  const canvas = surface.getCanvas();
  canvas.drawImage(art, 0, 0);
  for (const b of placed) canvas.drawParagraph(b.p, BOX.x, b.y);
  const pixels = canvas.readPixels(0, 0, {
    width: OG_WIDTH,
    height: OG_HEIGHT,
    colorType: CanvasKit.ColorType.RGBA_8888,
    alphaType: CanvasKit.AlphaType.Unpremul,
    colorSpace: CanvasKit.ColorSpace.SRGB,
  });
  // A copy: the surface frees its own memory below.
  const rgba = pixels ? Uint8Array.from(pixels as Uint8Array) : undefined;
  for (const b of placed) b.p.delete();
  surface.dispose();
  if (!rgba) throw new Error("cannot read the card's pixels back");
  return sharp(rgba, {
    raw: { width: OG_WIDTH, height: OG_HEIGHT, channels: 4 },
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
}
