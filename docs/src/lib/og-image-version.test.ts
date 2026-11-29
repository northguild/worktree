// @vitest-environment node
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { versionDist, versionImageUrls } from "./og-image-version";

// Expected values: plan #286 §8 decides the `?v=` value: the first 12 hex characters of the SHA-256 of the built
// PNG's bytes. The expectation is computed here by node:crypto, never by the code under test. The URL prefix is
// D6/§4: https://northguild.dev/worktree/og/<key>.png.
const OG = "https://northguild.dev/worktree/og/";
const BYTES = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
const HASH = createHash("sha256").update(BYTES).digest("hex").slice(0, 12);

// The alt tag's content looks like an image URL on purpose: only og:image and twitter:image may be rewritten.
const ALT = `<meta property="og:image:alt" content="${OG}x.png">`;
const metas = (url: string) =>
  `<meta property="og:image" content="${url}"><meta name="twitter:image" content="${url}">${ALT}`;

describe("versionImageUrls", () => {
  const knows = (path: string) => (path === "a/b.png" ? HASH : undefined);

  it("appends ?v=<12 hex> to og:image and twitter:image and touches nothing else", () => {
    const html = `<head>${metas(`${OG}a/b.png`)}<p>${OG}a/b.png</p></head>`;
    const out = versionImageUrls(html, OG, knows);
    expect(out).toBe(
      `<head>${metas(`${OG}a/b.png?v=${HASH}`)}<p>${OG}a/b.png</p></head>`,
    );
    expect(HASH).toMatch(/^[0-9a-f]{12}$/);
  });

  it("fails on a URL that is not a PNG under /worktree/og/", () => {
    for (const url of [
      "https://northguild.dev/worktree/og-image.jpg",
      `${OG}a/b.jpg`,
      "https://northguild.dev/other/og/a/b.png",
    ]) {
      expect(() => versionImageUrls(metas(url), OG, knows)).toThrow(
        /not a PNG under/,
      );
    }
  });

  it("fails on a URL that already has a query", () => {
    expect(() =>
      versionImageUrls(metas(`${OG}a/b.png?v=abc`), OG, knows),
    ).toThrow(/already has a query/);
  });

  it("fails on a PNG it cannot find", () => {
    expect(() => versionImageUrls(metas(`${OG}a/c.png`), OG, knows)).toThrow(
      /not in the build/,
    );
  });
});

describe("versionDist", () => {
  let root: string;
  const write = (rel: string, content: string | Uint8Array) => {
    const target = join(root, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "og-version-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("rewrites every built page from the PNG found in the build", () => {
    write("og/commands/branch.png", BYTES);
    write("commands/branch/index.html", metas(`${OG}commands/branch.png`));
    versionDist(root, OG);
    expect(readFileSync(join(root, "commands/branch/index.html"), "utf8")).toBe(
      metas(`${OG}commands/branch.png?v=${HASH}`),
    );
  });

  it("names the page and the URL when the PNG is missing", () => {
    write("faq/index.html", metas(`${OG}faq.png`));
    expect(() => versionDist(root, OG)).toThrow(
      new RegExp(`faq/index\\.html.*${OG}faq\\.png`),
    );
  });
});
