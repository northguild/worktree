// @vitest-environment node

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { placeCard, renderCard } from "./og-art";
import { ogCards } from "./og-cards";

// Expected values do not come from renderCard. Sources:
// - 1200 x 630 and the safe square x 285..915: the plan's section 8 table (the issue's own figures).
// - 307,200 bytes: WhatsApp skips a preview over 300 KB (the issue); section 8.
// - x 313..887: the safe square less the 28-pixel margin (section 4: 285+28 to 915-28).
// - PNG header: the PNG specification (RFC 2083 / W3C PNG 2nd ed.): signature, then IHDR with width and height as
//   big-endian 32-bit at byte 16 and 20, bit depth at 24, colour type at 25; colour type 3 is a palette image.
// - 4.5:1: WCAG 2.2 SC 1.4.3; relative luminance per WCAG 2.2's definition, written out again here.
// - the text colours: --gmt-ice 207,234,242 and --gmt-ice-dim 152,178,190 (docs/src/styles/northguild/tokens.css).
const LEFT = 285 + 28;
const RIGHT = 915 - 28;
const MAX_BYTES = 307_200;
const CONTENT = fileURLToPath(new URL("../content/docs", import.meta.url));
const ART = resolve(
  fileURLToPath(new URL("../assets/og-art.png", import.meta.url)),
);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sourceFiles(join(dir, entry.name))
      : [join(dir, entry.name)],
  );
}

function docsEntries() {
  return sourceFiles(CONTENT)
    .filter((file) => /\.mdx?$/.test(file))
    .map((file) => {
      const line = readFileSync(file, "utf8")
        .split("\n")
        .find((l) => l.startsWith("title: "));
      if (!line) throw new Error(`${file} has no title:`);
      return {
        id: relative(CONTENT, file)
          .replace(/\.mdx?$/, "")
          .replace(/\/index$/, ""), // Astro drops a trailing /index from an entry id
        data: { title: JSON.parse(line.slice("title: ".length)) as string },
      };
    });
}

const cards = ogCards(docsEntries());
const keys = Object.keys(cards);

function luminance(r: number, g: number, b: number) {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

describe("renderCard", () => {
  it("returns a 1200 x 630 palette PNG under 307,200 bytes for the site card and every page", async () => {
    expect(keys).toHaveLength(30);
    for (const key of keys) {
      const png = await renderCard(cards[key]);
      const view = Buffer.from(png);
      expect(view.subarray(0, 8).toString("hex"), key).toBe("89504e470d0a1a0a");
      expect(view.readUInt32BE(16), `${key} width`).toBe(1200);
      expect(view.readUInt32BE(20), `${key} height`).toBe(630);
      expect(view[24], `${key} bit depth`).toBeLessThanOrEqual(8);
      expect(view[25], `${key} colour type`).toBe(3);
      expect(png.length, `${key} bytes`).toBeLessThanOrEqual(MAX_BYTES);
    }
  }, 120_000);

  it("draws something over the art: a card differs from the bare art", async () => {
    const art = await sharp(ART).removeAlpha().raw().toBuffer();
    const card = await sharp(
      await renderCard({ kind: "page", title: "worktree branch" }),
    )
      .removeAlpha()
      .raw()
      .toBuffer();
    expect(card.length).toBe(art.length);
    expect(card.equals(art)).toBe(false);
  });

  it("throws, naming the title, when even the smallest size needs three lines", async () => {
    const title = "an exceedingly long page title ".repeat(12).trim();
    await expect(renderCard({ kind: "page", title })).rejects.toThrow(title);
  });
});

describe("placeCard", () => {
  it("keeps every line's box inside x 313..887 and in at most two lines", async () => {
    for (const key of keys) {
      const placed = await placeCard(cards[key]);
      for (const box of placed.boxes) {
        expect(box.x, `${key} left`).toBeGreaterThanOrEqual(LEFT);
        expect(box.x + box.width, `${key} right`).toBeLessThanOrEqual(RIGHT);
      }
      expect(placed.titleLines, `${key} lines`).toBeLessThanOrEqual(2);
    }
  }, 60_000);

  it("centres a box in the square (the square's middle is x 600)", async () => {
    for (const key of ["site", "commands/branch", "faq"]) {
      const { boxes } = await placeCard(cards[key]);
      for (const box of boxes) {
        expect(box.x + box.width / 2, key).toBeCloseTo(600, 0);
      }
    }
  });

  it("never shortens a title with an ellipsis", async () => {
    for (const key of keys) {
      const card = cards[key];
      const text = JSON.stringify(card);
      expect(text).not.toContain("…");
      expect((await placeCard(card)).text).toContain(
        card.kind === "site" ? "worktree" : card.title,
      );
    }
  }, 60_000);

  it("has the site card say 'worktree' and its line, on one title line", async () => {
    const placed = await placeCard(cards.site);
    expect(placed.text).toBe("worktree\nA git worktree for every branch.");
    expect(placed.titleLines).toBe(1);
  });

  it("puts text at least 4.5:1 against the brightest art pixel behind each box", async () => {
    const { data, info } = await sharp(ART)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([1200, 630]);
    const ICE = luminance(207, 234, 242);
    const ICE_DIM = luminance(152, 178, 190);
    for (const key of keys) {
      const placed = await placeCard(cards[key]);
      for (const box of placed.boxes) {
        let brightest = 0;
        for (
          let y = Math.floor(box.y);
          y < Math.ceil(box.y + box.height);
          y++
        ) {
          for (
            let x = Math.floor(box.x);
            x < Math.ceil(box.x + box.width);
            x++
          ) {
            const i = (y * 1200 + x) * 3;
            brightest = Math.max(
              brightest,
              luminance(data[i], data[i + 1], data[i + 2]),
            );
          }
        }
        const text = box.color === "ice" ? ICE : ICE_DIM;
        expect(
          (text + 0.05) / (brightest + 0.05),
          `${key}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  }, 60_000);
});
