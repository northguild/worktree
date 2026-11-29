# Notes

Branch-local, non-blocking observations from the share-cards (#286) gates. Read by a person, not by any
phase; `/feature-close` deletes this file.

## Phase 1 — card art

- Contrast is measured over `TEXT_BOX` (x 341–859, y 203–427), narrower than the panel (x 313–887) that §4 lets text span. Phase 2 should measure where text actually lands, or keep text inside `TEXT_BOX`.
- The panel's 0.9 wash hides most of the graph, and the old card's ambient leaf cloud is gone. A design call for §9's "the look needs a person".
- The CLI's refusal to write below 4.5:1 or over 307,200 bytes (`build-og-art.mjs` exit paths) has no test.
- `canvaskit-wasm` and `sharp` are exact-pinned while their neighbours use carets — deliberate (`tooling/dependencies.md` pins build tools); don't "fix" it in a later bump.
- The script's run line uses `--disable-warning=MODULE_TYPELESS_PACKAGE_JSON`; Phase 6's `docs/README.md` entry should use the same.
- `build-og-art.mjs` declares `GRAPH_HEIGHT` but nothing reads it; `GRAPH_SCALE` repeats the expression.
- The head-ring test's `x > 610` threshold is read off the rendered layout, not derived from `HEAD.at[0]`.

## Phase 2 — card renderer and card set

- The "never shortens a title with an ellipsis" test (`og-art.test.ts`) checks nothing: `layout.text` is always `card.title`. The rule is really pinned by the over-long-title throw.
- Implemented but not asserted: the vertical bound y 203–427 (only indirectly, via contrast), that the size chosen is the largest that fits, and that only Michroma is used. Seam: `placeCard`'s `boxes`, `titleSize`, `titleLines`.
- An unbreakable word longer than the box is split mid-word (no real title has one).
- The plan's counts disagree: D1 says "30 finished cards"; D3 and Phase 4 give site + 28 page cards (29). The build follows D3.
- `og-art.ts` has two module-level arrow helpers where `typescript/rules.md` asks for `function` declarations; the repo does the same elsewhere.
- Test-side: `docsEntries` is duplicated in both test files; `JSON.parse(...) as string` in `og-cards.test.ts`; the page counts (30 files, 29 keys) need editing whenever a page is added.
- Pre-existing, not this feature's: `llms-txt.ts:12`'s comment cites `commands/index` as an entry id; Astro's id is `commands`.
- Fixed in-phase after Gate 2: both test fixtures built ids like `commands/index`; they now drop `/index` as Astro does.

## Phase 3 — the `/og/` route

- `[...route].ts` casts `png as Uint8Array<ArrayBuffer>` with no comment; it covers for `renderCard`'s own `Promise<Uint8Array>` signature. A comment, `new Uint8Array(png)`, or a tighter return type would each settle it.
- The props type `Awaited<ReturnType<typeof getStaticPaths>>[number]["props"]` could be Astro's `InferGetStaticPropsType<typeof getStaticPaths>`.
- `getStaticPaths` and `GET` are exported arrows (as `llms.txt.ts` does) where `typescript/rules.md` asks for `function` declarations.
- Nothing pins the route's key-to-file mapping until Phase 5's audit rules (card file exists, PNG, 1200×630, ≤ 307,200 bytes); hold Phase 5 to it.

## Phase 4 — per-page tags and the versioning integration

- Deviation: Phase 4 changed `audit-dist.mjs`'s `builtFileOf` (a Phase 5 file) to drop a URL's query and fragment, because the `?v=` query made all 29 pages fail "is not a file in the build". One test pins it. Side effect, correct: an icon href with a query now resolves too.
- Head's per-page values (`og:locale` `en_US`, a page's own card vs `site`, the index/404/dox fallback) have no rule yet; §4's Audit paragraph is Phase 5's and should pin them.
- Nothing tests that `versionOgImages()` stays first in `integrations`; moving it after `sitemap()` would go unnoticed.
- `Head.astro` adds two module-level arrows (`isImageEntry`, `meta`), following the file's existing `namesThisUrl`.
- `entry.id in cards` (Head.astro) would also match prototype keys; `Object.hasOwn` would be exact. No real id is affected.

## Phase 5 — audit rules, and the old card removed

- `og-image-version.test.ts:41` (Phase 4's file) changed its non-card example URL from `…/og-image.jpg` to `…/share.jpg` so the done-when grep is clean; the test means the same.
- The audit's code was written before its tests; the caller's mutation spot checks (hash, locale) turned tests red.
- `imageSize` keeps a JPEG branch that no longer affects any result (its only caller requires `image/png`).
- The `<title>` fallback for the alt-vs-title rule is never tested failing (pin it on `/dox/`); the test "fails the 404 and /dox/ for a card that is the page's title" checks only the 404, and two lines in that group do nothing.
- In `auditDox` the "header, controls and graphics" comment now sits above the `auditShare` call it does not describe.
- `og:image:width` and `:height` share one rule and line, as before.
- The card URL key pattern `[a-z0-9][a-z0-9/-]*` would reject a future page id with `_` or `.` through the URL-form rule.
