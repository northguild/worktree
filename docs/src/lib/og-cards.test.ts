// @vitest-environment node

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ogCards, ogImageAlt, SITE_CARD_LINE } from "./og-cards";

// Expected values do not come from ogCards. The keys come from D3 of the plan: the route id of each page of
// the site with `/` kept, the landing (`index`) being the site card and the 404 having no card of its own.
// The ids and titles are read from the source files, the way llms-txt.test.ts reads them.
const CONTENT = fileURLToPath(new URL("../content/docs", import.meta.url));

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

describe("ogCards", () => {
  const entries = docsEntries();
  const cards = ogCards(entries);

  it("reads 31 source files: 30 pages and the 404", () => {
    expect(entries).toHaveLength(31);
  });

  it("has the site card and one card per page except the landing and the 404: 30 keys", () => {
    // 31 source files, less index (the landing's card is the site card) and 404 (no card), plus `site`.
    expect(Object.keys(cards)).toHaveLength(30);
    expect(cards).toHaveProperty("site");
    expect(cards).not.toHaveProperty("index");
    expect(cards).not.toHaveProperty("404");
  });

  it("keys a page by its route id with the slash kept", () => {
    expect(cards["commands/branch"]).toEqual({
      kind: "page",
      title: "worktree branch: create a git worktree for a new branch",
    });
    expect(cards["guides/rex-sessions"]).toMatchObject({ kind: "page" });
    expect(cards.faq).toMatchObject({ kind: "page" });
  });

  it("gives every page card its own title, and nothing else", () => {
    for (const entry of entries) {
      if (entry.id === "index" || entry.id === "404") continue;
      expect(cards[entry.id]).toEqual({
        kind: "page",
        title: entry.data.title,
      });
    }
  });

  it("quotes the landing's line on the site card", () => {
    // The line is the issue's: the hero's heading.
    expect(cards.site).toEqual({
      kind: "site",
      line: "A git worktree for every branch.",
    });
    expect(SITE_CARD_LINE).toBe("A git worktree for every branch.");
  });
});

describe("ogImageAlt", () => {
  it("quotes the line on a site card", () => {
    expect(ogImageAlt({ kind: "site", line: "A line." })).toContain(
      '"A line."',
    );
  });

  it("describes a page card and is never its title alone", () => {
    const alt = ogImageAlt({ kind: "page", title: "worktree branch" });
    expect(alt).not.toBe("worktree branch");
    expect(alt).toContain("worktree branch");
    expect(alt.length).toBeGreaterThan("worktree branch".length + 20);
  });
});
