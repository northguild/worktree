# Verification commands

This project's real verification stack. **Gate 1 reads this file** — no skill, agent prompt or role file
carries a copy of these commands, because a hardcoded stack rots the moment the project changes shape.

This is the single home for every command in this project. If you find a command written down anywhere else
in `context/`, that copy is the one that is wrong.

Keep it in step with CI. If a command here fails while CI is green, this file is the one that is wrong.

**Every command below was run from the repo root on 2026-10-18 and exited 0** (re-verified by `/onboard`
under `@baldurpan/create-ai-workflow` 0.26.0, in this worktree and in a fresh clone; first verified
2026-09-06). Anything that did not is recorded as such rather than written into a section. The one
later addition, `pnpm --filter docs typecheck`, was added on 2026-10-26 for #152 and run from the repo
root of a worktree that day, exiting 0; it has not been run in a fresh clone.
`astro check` in Typecheck and `pnpm docs:build` in Build were added on 2026-11-04 for #235 and run from the repo
root of a worktree that day, exiting 0. `pnpm --filter docs worker:bundle-check` in Build was added on 2026-11-08 for #257
(phase 3) and run from the repo root of a worktree that day with no `CLOUDFLARE_*` variable set, exiting 0; it has not
been run in a fresh clone.

## Prerequisites

- **Node 26.12.1** (`devEngines.runtime` in `package.json`; every workflow reads it through
  `node-version-file: package.json`, and pnpm downloads it for a local install) and **pnpm 12.15.0** (the
  `packageManager` field in `package.json`; an older pnpm that manages package-manager versions switches to
  it on its own). **npm does not download it**: any `npm` command run in the repo on another Node exits with
  `EBADDEVENGINES`, so use pnpm, or switch the shell to 26.12.1 first.
- **The tree is prepared** — see *Prepare a fresh tree* below. A worktree made by `worktree branch` starts
  with no `node_modules`, and every section here then fails with `command not found`. A *stale*
  `node_modules` is the next thing to suspect when lint or the docs tests fail: this repo moved from the
  `@burglekitt` org to `@northguild` in 35fc08f, and an install predating that leaves
  `@northguild/gmt-biome` and `@northguild/gmt` absent while the lockfile already names them. The symptoms
  are a biome `Cannot read file` plugin error and `Failed to resolve import "@northguild/gmt"` in the docs
  suite.

## Lint

```bash
pnpm check
```

`biome check` runs format, lint and assist rules in one pass. CI runs `pnpm format` and `pnpm lint` as two
separate steps; `check` is a superset of both, so a green `check` here means both CI steps pass.

**If lint ever dies with a configuration error, read this before debugging your own config.** Biome 2
discovers *any* file named `biome.json` or `biome.jsonc` anywhere in the tree and loads it as a nested
config — and it does so before `files.includes` is consulted, so no exclusion in the root config can
prevent it. Fourteen exclusion shapes were tested on 2026-09-05 and none work; the only fix is that no such
filename exists in the tree. The standards bundle ships a Biome starter template that originally landed as
`context/standards/templates/biome.json` and broke `check`, `lint` and `format` together. It is renamed to
`biome-example.json` here, and that rename is permanent: `context/standards/` is project-owned (see
[`stack.md`](stack.md)), so `update` no longer writes to it. Keep it that way — never let a file named
`biome.json` or `biome.jsonc` back into the tree.

**The one exclusion that does work is `.gitignore`**, through `vcs.useIgnoreFile`. Every phase tree under
`.phase-trees/` is a full checkout carrying its own `biome.json`, and `/onboard` showed on 2026-10-18 that
without the `.phase-trees/` entry in `.gitignore` this command dies with *Found a nested root
configuration*; with it, a planted lint error, type error and failing tests there were invisible to every
section of this file. Keep that entry.

## Typecheck

```bash
pnpm typecheck
pnpm --filter docs typecheck
```

The root `tsconfig.json` includes only `src/`, so the second command is what type-checks the `docs`
workspace, `docs/worker/` included. It first runs `worker:build-context`, which regenerates the gitignored
`docs/worker/docs-context.ts` (the check cannot resolve `worker.ts`'s import of it otherwise) and rewrites the
tracked `docs/src/chat/docs-routes.generated.ts` in place, then runs `astro check`, which type-checks the
TypeScript, TSX and Astro files the docs `tsconfig.json` includes. That rewrite changes
nothing while the committed routes file is current. If a docs page was added without regenerating it, the
file shows as modified after this section, as it would after `pnpm docs:build`, and the regenerated file
belongs in the change. It needs no `PUBLIC_GEMINI_WORKER_URL`. CI runs both typecheck commands.

## Build

```bash
pnpm build
pnpm docs:build
pnpm --filter docs worker:bundle-check
```

`pnpm docs:build` syncs the version, regenerates the Worker context, then runs `astro build` into `docs/dist/`,
a sitemap and the Pagefind index included. It needs no environment: verified with `GEMINI_WORKER_URL` and
`PUBLIC_GEMINI_WORKER_URL` unset (the chat falls back to `http://localhost:8787`; `docs-deploy.yml` sets the
variable for the real build). Like `pnpm --filter docs typecheck`, it rewrites `docs-routes.generated.ts` in place. It also runs
`docs:sync-version`, which is a no-op while `docs/src/lib/site-meta.ts` is current with `package.json`; a modified
`site-meta.ts` after Build is drift to commit, not a by-product.

`pnpm --filter docs worker:bundle-check` builds the chat Worker and runs `wrangler deploy --dry-run` on it
(output under the gitignored `docs/worker/dist/dry-run/`): it proves the Worker still bundles for Cloudflare and needs **no credentials**,
because a dry run builds the upload and sends nothing. It does not run the Worker; that is `pnpm --filter docs worker:dev` (plan #257 §8 named `wrangler dev --local`, which
disables the Worker's remote bindings; #367 dropped the flag).

## Audit

```bash
pnpm docs:audit-dist
```

Runs after `pnpm docs:build` (Build above), because it reads `docs/dist/`; with no build it exits 1 saying it
cannot audit the directory (ENOENT). It asserts the SEO requirements of #235 over the built site: on each of the 31 pages a
unique meta description of at most 155 characters, one canonical link in the form
`https://northguild.dev/worktree/<path>/`, Open Graph and Twitter tags, JSON-LD of the right types, and a "Last updated" date equal to `git log --follow -1` for the page's source file (as a UTC
date) — except the landing, which has no footer and so must carry no date; no page may carry an "Edit page" link into
GitHub's editor (removed 2026-11-04; gmt's docs have none); no page
may carry the project line the footer once had (licence, CLI version, maintainers); no page may show the northguild
organisation's GitHub avatar (`github.com/northguild.png`), the second logo the footer once had, and no id may appear
twice on a page; across the site, a sitemap and an `llms.txt` (llmstxt.org format) each listing exactly those 31
URLs, a `404.html` (with the site's search, a link to Getting Started at `/worktree/getting-started/`, and no canonical link or JSON-LD), a landing at the root (a heading, a "Get started" link to `/worktree/getting-started/`, one "Ask Dox" link to `/worktree/dox/` and no "Ask Dox" button, no second action and no section below the hero; the root alone may carry the site default description), and no `shuding/nextra` string. The date rule is only meaningful on
full git history (CI uses `fetch-depth: 0`): on a shallow clone Starlight and the oracle both read the same truncated log. A page whose source file has no commit yet (a new or just-renamed one) fails the date rule with "no git history", so run the audit after committing it. It prints every failed rule, one line each, and
exits 1 on any. To run it by hand: `pnpm docs:build && pnpm docs:audit-dist`, or point it at another build with
`node docs/scripts/audit-dist.mjs <dir>`. It also checks accessible names on every page and the 404 (each button named, a name beside visible text containing it, each `<select>` labelled, the search button) and that the built CSS gives `[role=tab]` a minimum height of at least 44px; the search *input* is made in the browser and is checked there. Every file under `dist/_astro/` must carry a hash of five or more characters in its name (`name.hash.ext`), because `docs/deploy/_headers` serves that folder `immutable` for a year; the failure names the file.
#287 Phase 3 (2026-11-08) added: in `llms.txt` the changelog sits under `## Optional` and the other pages under `## Documentation` (#398 moved the About page to `## Optional` too); on each of the 31 pages exactly one `<link rel="describedby" type="text/plain" href="https://northguild.dev/worktree/llms.txt">` whose target is a file in the build, and none on `404.html`.
#287 Phase 4 (2026-11-08) added: every built `index.html` and `404.html` must be at most 1,048,576 bytes on disk (Apple TN3156 limits a link preview's main resource to "1 MB", read as 1 MiB); the failure names the page and its size in bytes.
Phase 13 added: on every page and the 404, the header's two NorthGuild links (`https://northguild.dev/` reading "NorthGuild", `/worktree/` reading
"worktree"), each named by its own visible text, and the GitHub and Discord links (new tab, `rel=noopener`, "(opens in a new tab)" in the name) and the heart (#398: one link to `/worktree/about/`, the same tab, no `target` or `rel`, named and titled "About and sponsor", `aria-current="page"` on `/about/` and on no other page, and no class or id with the word sponsor in it); every `<svg>`
hidden or a named image; the 404's heading a git error line (`fatal: ...`); and no cyan: it reads the `--gmt-cyan*` variables and their literal colours
from the vendored tokens and fails if any reaches a used rule, a used custom property, the HTML or a script in the build (the vendored definitions, rules for
classes no page uses and values `theme.css` overrides are not findings). The contrast of every themed pair is separate: `node docs/scripts/theme-contrast.mjs`
prints it, and its test in `pnpm docs:test` fails under 4.5:1 (text) or 3:1 (controls, rings).
Plan §9 Q3 added the share image, and #286 (2026-11-29) replaced the single JPEG with a PNG card per page. On every page, the 404 and `/dox/`: an `og:image` that is exactly
`https://northguild.dev/worktree/og/<key>.png?v=<12 lowercase hex>`, where the hash is the first 12 hex characters of the built file's SHA-256, and the file is a PNG by
its own header (a JPEG fails), 1200×630 and at most 307,200 bytes (WhatsApp skips a preview over 300 KB), with `og:image:type` `image/png` and `og:image:width` and `:height`
saying 1200 and 630; a `twitter:image` equal to the `og:image`; exactly one `og:locale`, `en_US`; and `og:image:alt` and `twitter:image:alt` both present and neither the
page's title. The card is the page's own (its path, `commands/branch` for `commands/branch/`), except the landing, the 404 and `/dox/`, which name `site` (`site.png`). On
every page and the 404, a `<link rel="icon">`, with every icon link (`icon`, `shortcut icon`, `apple-touch-icon`) naming a regular file in the build; and a
`<title>` that is its `og:title` and `og:site_name` joined by GMT's ` · ` (2026-11-04, replacing ` | `), or its `og:title` alone where that names the site. The script's own test,
`docs/scripts/audit-dist.test.mjs`, runs under `pnpm docs:test` (the docs Vitest config takes any `*.test.mjs`).
Phase 16 added, for the leaf-particle hero (D18): the root alone loads the hero loader (the page script built from `HeroLeaves.astro`) and no other
page, the 404 included, does or carries the hero's art box; no page loads the effect's chunks (`particles.*`) up front, whether by a script, a modulepreload or
a static import, the loader reaching them only through a dynamic `import()`; the loader is at most 2 KB gzipped and the effect with everything it imports, together,
at most 32 KB gzipped; and on the landing there is one canvas and one still SVG, each `aria-hidden="true"`.
Rewritten for #352 (the settings gear replaces the theme toggle; the audit's header, controls and entrance rules), on every page and the 404: no `starlight-theme-select` anywhere (the header's, or a copy in the mobile menu), exactly one `<button>` named "Settings" in the `<header>` and no second one on the page, carrying a `popovertarget` that names a `[popover]` on the page, and that button in no element hidden below `md` (`sl-hidden`, `hidden`, an inline `display: none`), because it shows at every width, and in the built CSS the rule that hides the other chips of the right group below 50rem (`.social-icons > :not([data-settings-control])`) exists, excludes the gear's wrapper, and no rule hides the gear (`chips:` findings); and the theme provider's script (the override, not Starlight's, reading the `starlight-theme` key) inline in `<head>`. In the panel: an inline script after the controls that sets Mute's `aria-pressed` from `html[data-sound]` and the Dark theme switch's `checked` from `html[data-theme]` before the module runs (a page without it, or with it before the controls, fails); one native range named "Volume" (1 to 11) and one toggle button named "Mute" (`aria-pressed`); one switch named "Aura" and one radio group named "Aura track" holding the tracks "forest" and "overhead", a stylesheet that hides them under `html:not([data-aura])`, and the one inline script that sets `data-aura` on the landing and on no other page (the aura is the landing's alone).
Reading and keyboard order in the built `<header>`: the Dox link, then the heart, then GitHub, then Discord, then the gear (Dox < heart < GitHub < Discord < gear; #398). No page, the 404 included, names the sound engine's chunk (`engine.*`) up front, whether by a script, a modulepreload or a static import; `cue.ts`'s dynamic `import()` is the only way to it. `theme-contrast.mjs` measures the gear's icon beside the heart, GitHub and Discord icons (the same chip), the settings panel's pairs (the switch's track edge and leaf edge in the state each theme shows, the switches' focus ring, the mute speaker, the reached stem and the unreached rail, each against the panel) and the Dox link's icon and current-page bar.
Added 2026-11-06 for #266 and amended by #352 (D16), the landing header's entrance: in the built `<header>`, the entrance marker (`data-landing-entrance`) is on the landing's alone (not any other page's, nor the 404's), and the landing's header holds the internal-arrival script inline (no `src`, reading `document.referrer` and setting `data-entrance-off`); in the built CSS (stylesheets and `<style>`) the `header-entrance-*` keyframes exist, and they and every rule that names one in an `animation` sit under `@media (prefers-reduced-motion: no-preference)` alone; and no rule outside a keyframe gives a header item `opacity: 0`, and no header element carries `style="opacity: 0"`. Every rule that animates an entrance keyframe is scoped to `[data-landing-entrance]` and gated by `:not([data-entrance-off])`; none uses a `forwards` or `both` fill; the keyframes animate only `opacity`, `transform` and `color`; and the fade never targets the wordmark (`.wordmark`), the whole title (`.title-wrapper`) or a `header-chip` as such, and on search only the open button (`site-search > button[data-open-modal]`), not the dialog's buttons. The chips (D16): the Dox link (`a.dox-link`) fades and takes the colour pass; the heart, GitHub, Discord and the gear take the colour pass and the gear has no fade (the heart, GitHub and Discord are northguild.dev's, there from the first paint); every colour pass starts from `--gmt-ice-dim` (the `header-entrance-ink` keyframe's first frame); and the passes' delays rise Dox < heart < GitHub < Discord < gear. `theme-contrast.mjs` measures the pass's start colour, `--gmt-ice-dim`, on the header glass (3:1).
Added 2026-11-08 for #287: the sitemap's `<lastmod>` on each page but the landing equals the datetime of that page's built footer `<time>` and is a W3C Datetime, and the landing's entry has none (a missing, an extra or a differing `lastmod` fails).
Added 2026-11-08 for #309 (phases 1 and 4), the Dox page and the links to it. `/dox/` is not one of the 31 pages and gets rules of its own: `dox/index.html` is built; it is `noindex`; it is in neither the sitemap nor `llms.txt`; it has the inline script that sets `data-dox-shell`, exactly one `astro-island`, the `<title>` `Dox · @northguild/worktree`, the site header, named controls and hidden or named graphics, no footer, and no id twice; and no other page or the 404 loads Dox code (the island's chunk, however referenced, or the stylesheet that carries the hive: "Dox code on `/dox/` alone"). The chat is a page and its entry points are plain links, so the launcher, the bubble and the shortcut have no rules: on every page and the 404 the `<header>` has one link to `/worktree/dox/` named "Chat with Dox", before the heart, GitHub, Discord and the gear (first in the right group), carrying `aria-current="page"` on `/dox/` and on no other page; every page with a sidebar (the 31 but the landing) has a mobile menu (`mobile-preferences`, matched as a class token), and the menu has the same link, named alike, before the social icons; and the landing has one "Ask Dox" link to `/worktree/dox/` and no "Ask Dox" button. `theme-contrast.mjs` measures its icon like the gear's, on the header glass and (the mobile menu's copy) on the page background the phone menu sits on, and the current-page bar and the landing's "Ask Dox" text and border.
Added 2026-11-04 for #235 and run from the repo root of a worktree that day, exiting 0. CI runs `pnpm docs:build` then
`pnpm docs:audit-dist` after `pnpm build`, and `docs-deploy.yml` runs the same pair before it deploys anything.

## Test

```bash
pnpm test
pnpm docs:test
```

No environment prefix is needed. `vitest.config.ts` pins `env: { FORCE_COLOR: "0" }`, which is load-bearing:
`src/commands/cleanup.ts:37` wraps a count in `chalk.bold` while `src/commands/cleanup.test.ts:176-178`
asserts the *unstyled* string, so before that pin the suite passed in CI (no TTY) and failed in any
interactive shell. If a console assertion ever starts failing only on someone's machine, check that pin
first.

`pnpm test` covers `src/` and `scripts/`; `pnpm docs:test` covers the `docs` workspace including the Cloudflare Worker and the
Dox chat's offline evals (`docs/evals/offline.test.ts`, no model and no key: it scores every case's retrieval against the
committed `docs/evals/baseline.json`, so a docs page or a retrieval change that moves a score fails here until the baseline is
rewritten in the same change).
CI runs both. As of 2026-11-04 that is 2756 and 362 tests respectively — a snapshot for recognising a suite
that did not run, not a figure to assert against. It goes stale on any commit that adds a test, so correct
it in passing rather than treating a mismatch as a failure.

## Test markers

```bash
! git grep --untracked -nE '(^|[^A-Za-z0-9_.])(it|test|describe|suite)(\.[A-Za-z]+)*\.(only|skip|todo|fails|skipIf|runIf)([^A-Za-z0-9_]|$)' -- '*.test.ts' '*.test.tsx' '*.test.mjs'
```

Fails when any test file — tracked or new — holds a focused, skipped, todo or expected-to-fail test,
including chained forms such as `it.concurrent.skip` and conditional ones such as `describe.skipIf(…)`.
Vitest reports a skipped test as a pass and a focused one silences every test beside it, so *Test* above
can exit 0 while asserting almost nothing. **Biome does not cover this:** `noFocusedTests` reports `it.only`
but `pnpm check` still exits 0, and nothing in the recommended set sees `.skip`, `.todo` or `.fails`.

`--untracked` is what makes it see a test a phase has just written, and it still honours `.gitignore`, so
`node_modules` and `.phase-trees/` stay out. The portable character classes are deliberate: `git grep -E`
on macOS does not honour `\b`, and a version of this command using it matched nothing at all. A property
access such as `expect(x.only)` inside a test does not trip it. Adopted by `/onboard` on 2026-10-18; a
test that genuinely has to be skipped is a conversation, not an edit to this pattern.

## Not run by Gate 1

- **`pnpm sync-version`** — generation, not verification. It *writes* `docs/src/lib/site-meta.ts`
  from `package.json`'s version, so it must never sit in a gate section: Gate 1 does not mutate the working
  tree. `pnpm changeset:prepare-release` runs it after `changeset version`, so the release pull request
  carries the result; run it by hand only to repair drift. `ci.yml` runs it and then hard-fails on drift via
  `git diff --exit-code`.
- **`pnpm --filter docs evals:baseline`** — generation, not verification. It *writes* `docs/evals/baseline.json` from the
  offline evals (Vitest, with `EVALS_WRITE_BASELINE=1`) and formats it with Biome, so it must never sit in a gate section.
  Run it when a score moved on purpose and commit the file with the change; `pnpm check` then passes on the rewritten file.
- **`pnpm --filter docs evals:live`**, **`pnpm --filter docs worker:dev:evals`** and **`worker:dev:evals:gemini`** — not gates: they
  spend real quota. `worker:dev:evals` starts the built Worker as its `[env.evals]` environment with Workers AI bound remote, so every
  question the runner asks draws on the account's daily Neurons (the pool the live site answers from); `evals:live` asks it and
  refuses to run when `CI` is set. They need `wrangler login` and the network. `evals:live --help` and a run with no Worker at
  `--base` spend nothing. A run with `--write-baseline` rewrites `docs/evals/live-<brainId>.json`. Never run them to verify anything;
  the runbook is `docs/evals/README.md`. `wrangler deploy --dry-run --env evals` is safe and credential-free.
- **`node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON docs/scripts/build-og-art.mjs`** — generation, not verification. It *writes*
  the committed `docs/src/assets/og-art.png` (the share cards' art), exits 1 without writing when the text's contrast is under 4.5:1 or
  the PNG is over 307,200 bytes, and is run by hand when the art should change, never by the build. Commit the PNG with the change;
  `build-og-art.test.mjs` in `pnpm docs:test` fails when the committed file's pixels differ from what the script draws now
  (pixels, not bytes: the PNG's deflate differs by CPU, so a file drawn on macOS is a byte longer on CI's Linux).
- **`pnpm changeset:add`** — not a gate: interactive (it prompts for a bump level and a description) and it
  writes a `.changeset/*.md` file. Run it when a change owes a release note, per [`release.md`](release.md).
- **`pnpm changeset:status`** — not a gate: it compares against `origin/main`, so it needs that ref and a
  full-depth clone (`fetch-depth: 0`), and a local result is meaningless without them. It is the
  `release-note.yml` pull request check; Gate 1 runs per phase while a note is owed once per feature.
- **`pnpm changeset:prepare-release`** — not a gate: it mutates the tree (bumps `package.json`, writes
  `CHANGELOG.md`, deletes the consumed notes) and is run once, by a maintainer, to make a release pull
  request. Never run it to verify anything.
- **`pnpm --filter docs web-vitals`** — not a gate: a measuring script (`docs/scripts/web-vitals.mjs`). It runs Lighthouse
  through `npx`, drives Playwright Chromium and calls PageSpeed Insights, so it needs the network, a served build
  (`--origin http://127.0.0.1:<port>`, pages under `/worktree/`) and Chromium installed by hand
  (`pnpm --filter docs exec playwright install chromium`; the `playwright` package does not download it). It prints LCP, CLS,
  TBT and INP and writes nothing; no CI job runs it. `PSI_API_KEY` (optional, for `--live`) is read from the environment.
- **`pnpm --filter docs deploy:smoke`** — requests the live `https://northguild.dev/worktree/` and retries up to 6
  times, 10 s apart (about a minute), so it needs the network and a deployed site; `docs-deploy.yml` runs it after the deploy.
  Besides the routes it asserts three headers by exact value: `Cache-Control: public, max-age=31536000, immutable` on a
  hashed asset (one it picks from `docs/dist/_astro/`, so build first), `X-Robots-Tag: noindex` on `llms.txt`, and on a page
  no `X-Robots-Tag` and no `immutable` `Cache-Control`. `SMOKE_ORIGIN=http://127.0.0.1:<port>` points it at `docs/.deploy` served by `wrangler dev --local`.
- **`pnpm --filter docs stage:deploy`** and **`pnpm --filter docs build:legacy`** — produce the gitignored
  `docs/.deploy/` and `docs/legacy/` for the deploy jobs; neither verifies anything.
- **`pnpm --filter docs worker:deploy`** and any `wrangler deploy` without `--dry-run` (the chat Worker's and the site's) — need `CLOUDFLARE_API_TOKEN` and
  `CLOUDFLARE_ACCOUNT_ID`. Never run against production from a workstation; `worker-deploy.yml` owns it.

## Prepare a fresh tree

```bash
pnpm install --frozen-lockfile
```

What makes a clean checkout of this repository runnable — and here it is the whole of it. **Gate 1 does
not run it**, which is why it sits below that line: an ordinary phase works in a tree that is already
prepared. `/feature-implement` runs it in each fresh checkout it makes for a round of phases.

Verified by `/onboard` on 2026-10-18 in a `git clone --no-hardlinks` of this repository: after this one
command every gate section above exited 0, and `git status --porcelain` printed nothing. Nothing else is
needed — `pnpm build` is not a prerequisite of the tests, and the Worker's generated `docs-context.ts` is
aliased to a committed stub in `docs/vitest.config.ts`. `--frozen-lockfile` is the form that reads the
lockfile instead of rewriting it, the same one CI uses; plain `pnpm install` could dirty the tree and cost
the round.

## Rules

- **A missing entry is skipped, never faked.** An empty section above means there is no such step. Gate 1
  skips it and says so; it never substitutes a command it invented.
- **Audit needs a fresh build.** Run it after `pnpm docs:build`, never against a `docs/dist/` left over from before the change.
- **Docs-only changes run Lint only**, plus a read of the diff. Skip build and test for changes that touch
  no application code.
- **Exit 0 is the verdict.** A non-zero exit is a Gate 1 failure regardless of what the summary text says.
- **If this file has no filled-in section at all, Gate 1 stops and says so.** It does not guess.
