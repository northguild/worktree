/**
 * Puts `?v=<hash>` on the share image URLs of the built pages (plan #286 D5).
 *
 * Platforms cache an image by its URL, so a redrawn card under the same URL stays stale. The hash is the first 12 hex
 * characters of the SHA-256 of the PNG's bytes, so the URL changes exactly when the image does. The PNGs and the pages
 * are made in the same build in no fixed order, so the rewrite runs afterwards, on `astro:build:done`, over the built HTML.
 *
 * It is listed before `starlight()` in astro.config.mjs: hooks run in list order, so every later hook reads the final HTML.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";

/** Where the cards are served: the `og:image` URL of every page starts with this. */
export const OG_URL_PREFIX = "https://northguild.dev/worktree/og/";

/** The first 12 hex characters of the SHA-256 of a file's bytes. */
export function imageHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 12);
}

/** A start tag of `<meta property="og:image">` or `<meta name="twitter:image">` (not `og:image:alt` and the like). */
const IMAGE_META =
  /<meta\b(?=[^>]*\b(?:property="og:image"|name="twitter:image")[\s/>])[^>]*>/g;

const CONTENT = /(\bcontent=")([^"]*)(")/;

/**
 * `html` with `?v=<hash>` after the URL in `og:image` and `twitter:image`, every other byte unchanged. `hashOf` gets
 * the PNG's path under the prefix (`commands/branch.png`) and returns its hash, or undefined when the build has no such
 * file. Throws for a URL with a query already, one that is not a PNG under `prefix`, and a PNG `hashOf` does not know.
 */
export function versionImageUrls(
  html: string,
  prefix: string,
  hashOf: (path: string) => string | undefined,
): string {
  return html.replace(IMAGE_META, (tag) =>
    tag.replace(CONTENT, (_all, open: string, url: string, close: string) => {
      if (url.includes("?")) {
        throw new Error(`share image URL "${url}" already has a query`);
      }
      if (!url.startsWith(prefix) || !url.endsWith(".png")) {
        throw new Error(
          `share image URL "${url}" is not a PNG under ${prefix}`,
        );
      }
      const path = url.slice(prefix.length);
      const hash = hashOf(path);
      if (hash === undefined) {
        throw new Error(`share image ${url} is not in the build (og/${path})`);
      }
      return `${open}${url}?v=${hash}${close}`;
    }),
  );
}

function htmlFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return htmlFiles(full);
    return entry.name.endsWith(".html") ? [full] : [];
  });
}

/** Versions the share image URLs of every page under `root` (the build output, whose `og/` folder holds the cards). */
export function versionDist(root: string, prefix: string): void {
  const hashes = new Map<string, string | undefined>();
  const hashOf = (path: string): string | undefined => {
    if (!hashes.has(path)) {
      const file = join(root, "og", path);
      hashes.set(
        path,
        existsSync(file) ? imageHash(readFileSync(file)) : undefined,
      );
    }
    return hashes.get(path);
  };
  for (const file of htmlFiles(root)) {
    const html = readFileSync(file, "utf8");
    try {
      const next = versionImageUrls(html, prefix, hashOf);
      if (next !== html) writeFileSync(file, next);
    } catch (error) {
      throw new Error(
        `[og-image-version] ${file}: ${error instanceof Error ? error.message : String(error)}`,
        {
          cause: error,
        },
      );
    }
  }
}

export function versionOgImages(): AstroIntegration {
  return {
    name: "worktree-version-og-images",
    hooks: {
      "astro:build:done": ({ dir }) => {
        versionDist(fileURLToPath(dir), OG_URL_PREFIX);
      },
    },
  };
}
