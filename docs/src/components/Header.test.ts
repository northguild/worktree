// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isInternalArrival } from "../lib/internal-arrival";

// Header.astro's internal-arrival script runs before the header paints and cannot import the pure function, so it
// carries the same test inline (plan #266, D7). This runs the script as written in the source against the cases the
// pure function is tested on (internal-arrival.test.ts, whose expected values are the user's rule of 2026-11-06) and
// requires it to agree: it marks the page (`data-entrance-off` on <html>) exactly when the referrer is internal.
const source = readFileSync(new URL("./Header.astro", import.meta.url), "utf8");
const script = source.match(
  /<script is:inline define:vars=\{\{ base \}\}>([\s\S]*?)<\/script>/,
)?.[1];

const ORIGIN = "https://northguild.dev";
const BASE = "/worktree/";

/** Runs the inline script as the browser would, and reports whether it marked <html>. */
function marks(
  referrer: string,
  type: string | undefined = "navigate",
  origin = ORIGIN,
): boolean {
  if (script === undefined)
    throw new Error("Header.astro has no inline script");
  let marked = false;
  const document = {
    referrer,
    documentElement: {
      setAttribute: (name: string) => {
        if (name === "data-entrance-off") marked = true;
      },
    },
  };
  const performance = {
    getEntriesByType: () => (type === undefined ? [] : [{ type }]),
  };
  new Function("document", "location", "URL", "performance", "base", script)(
    document,
    { origin },
    URL,
    performance,
    BASE,
  );
  return marked;
}

describe("Header.astro's inline internal-arrival script", () => {
  it("exists, is inline, and can only turn the entrance off", () => {
    expect(script).toBeDefined();
    expect(script).not.toMatch(/data-landing-entrance/);
  });

  it.each([
    "",
    "https://example.com/some/page/",
    "https://northguild.dev/",
    "https://northguild.dev/pricing/",
    "https://northguild.dev/worktreeX/",
    "https://example.com/worktree/faq/",
    "http://northguild.dev/worktree/faq/",
    "not a url",
    "https://northguild.dev/worktree/",
    "https://northguild.dev/worktree/faq/",
    "https://northguild.dev/worktree/faq/?q=1#x",
    "https://northguild.dev/worktree",
  ])("agrees with isInternalArrival for %j on every navigation type", (referrer) => {
    for (const type of [
      "navigate",
      "reload",
      "back_forward",
      "prerender",
      undefined,
    ])
      expect(marks(referrer, type)).toBe(
        isInternalArrival(referrer, ORIGIN, BASE, type),
      );
  });
});

// #309 phase 4 (D2). Header.astro imports Starlight's virtual modules and cannot be rendered here; the built page is held
// to these rules by `docs/scripts/audit-dist.mjs`, and this pins the source that produces them: the right group lists the
// Dox link, named "Chat with Dox", current on /dox alone (gmt's Header.astro), and ends with the settings gear (#352, D1:
// Dox, language select, the heart (#398), GitHub and Discord, then the gear; the owner wants the three bars identical to GMT's).
describe("Header.astro's Dox link", () => {
  const right = source.slice(
    source.indexOf('<div class="sl-flex social-icons">'),
  );

  it("is the first of the right group, and the gear is the last: Dox, language select, the heart, GitHub and Discord, gear", () => {
    const at = (needle: string) => right.indexOf(needle);
    expect(at('class="header-chip dox-link"')).toBeGreaterThan(-1);
    expect(at("dox-link")).toBeLessThan(at("<LanguageSelect"));
    expect(at("<LanguageSelect")).toBeLessThan(at("<SocialIcons"));
    expect(at("<SocialIcons")).toBeLessThan(at("<SettingsControl"));
    expect(right).not.toMatch(/Theme\w*Select/);
  });

  it("is named Chat with Dox and goes to /dox/ under the site base", () => {
    expect(right).toContain('aria-label="Chat with Dox"');
    expect(right).toContain("href={`${base}dox/`}");
  });

  it("is the current page only on /dox", () => {
    expect(right).toContain('aria-current={onDox ? "page" : undefined}');
  });
});

// #398: the heart. SocialIcons.astro cannot be rendered here either, so its source is read; the built links are held to the
// same rules by the audit (the heart first of the three, in the same tab, current on /about/; GitHub and Discord in a new
// tab, `rel=noopener`, "(opens in a new tab)" in the name). The expected values are the issue's: the heart before GitHub, to
// this site's About page, no new tab, "About and sponsor" as name and tooltip, GitHub's size and style.
describe("SocialIcons.astro's heart", () => {
  const icons = readFileSync(
    new URL("./SocialIcons.astro", import.meta.url),
    "utf8",
  );
  const at = (needle: string) => icons.indexOf(needle);
  const entry = icons.slice(
    at('label: "About and sponsor"'),
    at('label: "worktree on GitHub"'),
  );

  it("comes first: the heart, then GitHub, then Discord", () => {
    expect(at('label: "About and sponsor"')).toBeGreaterThan(-1);
    expect(at('label: "worktree on GitHub"')).toBeGreaterThan(
      at('label: "About and sponsor"'),
    );
    expect(at('label: "NorthGuild on Discord"')).toBeGreaterThan(
      at('label: "worktree on GitHub"'),
    );
    expect(icons.slice(at('label: "NorthGuild on Discord"'))).toMatch(
      /^label: "NorthGuild on Discord",[^}]*\},\n\];/,
    );
  });

  it("goes to the About page under the site base, in the same tab, with the same name and tooltip and a filled heart", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the text asserted is the component's own template source
    expect(entry).toContain("href: `${base}about/`");
    expect(entry).toContain("external: false");
    expect(entry).toContain('title: "About and sponsor"');
    expect(entry).toContain("current: onAbout");
    expect(entry).toContain(
      'path: "M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35Z"',
    );
    expect(entry).not.toMatch(/opencollective|_blank|noopener/);
  });

  it("leaves GitHub and Discord in a new tab, GitHub to the project repository and Discord to the one invite in about.ts", () => {
    expect(icons).toContain("href: projectLink");
    expect(icons).toContain("href: DISCORD");
    expect(icons).toContain('import { DISCORD } from "../lib/about"');
    expect(icons).not.toContain("discord.gg");
    expect(icons).not.toContain("opencollective.com");
    expect(icons.match(/external: true/g)).toHaveLength(2);
  });

  it("is the current page on /about/ alone", () => {
    expect(icons).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the text asserted is the component's own source
      'const onAbout = Astro.url.pathname.replace(/\\/$/, "") === `${base}about`;',
    );
    expect(icons).toContain('aria-current={link.current ? "page" : undefined}');
  });

  it("is rendered by the one template: the chip, a new tab only for an external link, the new-tab name, the tooltip", () => {
    const template = icons.slice(icons.lastIndexOf("---"));
    expect(template.match(/<a\b/g)).toHaveLength(1);
    expect(template).toContain('class="header-chip"');
    expect(template).toContain('target={link.external ? "_blank" : undefined}');
    expect(template).toContain(
      'rel={link.external ? "noopener noreferrer" : undefined}',
    );
    expect(template).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the text asserted is the component's own template source
      "`${link.label} (opens in a new tab)` : link.label",
    );
    expect(template).toContain("title={link.title}");
    expect(template).toContain('viewBox="0 0 24 24"');
  });

  it("names nothing after the word sponsor in an attribute that is not read aloud", () => {
    expect(template(icons)).not.toMatch(
      /(class|id|data-[\w-]+)=["{][^"}]*sponsor/i,
    );
  });
});

function template(icons: string): string {
  return icons.slice(icons.lastIndexOf("---"));
}

// Phase 12 (Baldur, PR #354, Header.astro:84): the gear shows at every width, as GMT's does. The component cannot be
// rendered here, so the source is read: the expected structure is the review's, and the rendered result is checked by
// the audit (the gear is in no element hidden below md) and by the browser pass at 375px.
describe("Header.astro's right group", () => {
  const markup = source.slice(
    source.indexOf('<div class="header"'),
    source.indexOf("<style>"),
  );

  it("is not hidden below md, and holds Dox, the social icons and the gear in that order", () => {
    expect(markup).not.toMatch(/sl-hidden/);
    const order = [
      'class="header-chip dox-link"',
      "<SocialIcons />",
      "<SettingsControl />",
    ].map((part) => markup.indexOf(part));
    expect(order.every((at) => at > -1)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  // A source-text check of intent only. The real check is the audit's, over the built CSS (`chipHidingCssFindings` in
  // scripts/audit-dist.mjs: every rule hiding a `.social-icons` child excludes the gear's wrapper), which a selector that
  // also hid the gear would fail.
  it("hides every chip but the gear below 50rem, by a rule that is not in a layer", () => {
    const rule = source.match(
      /<style>\s*(?:\/\*[\s\S]*?\*\/\s*)?@media \(max-width: 49\.9375rem\) \{\s*\.social-icons > :global\(:not\(\[data-settings-control\]\)\) \{\s*display: none;/,
    );
    expect(rule).not.toBeNull();
  });

  it("keeps three direct children of .header: title, search, right group", () => {
    const direct = [...markup.matchAll(/^ {2}<div class="([^"]*)"/gm)].map(
      (m) => m[1],
    );
    expect(direct).toEqual([
      "title-wrapper sl-flex",
      "sl-flex print:hidden",
      "sl-flex print:hidden right-group",
    ]);
  });
});
