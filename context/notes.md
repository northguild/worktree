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
