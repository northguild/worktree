/**
 * The CanvasKit that draws the share cards, loaded once: `canvaskit-wasm`, the `full` build, because
 * only it draws text with a typeface. Node only. It finds the WASM by path (`locateFile`), so the build's
 * `/og/` route can load it; Phase 3's build is the proof that it does.
 */
import { createRequire } from "node:module";
import type { CanvasKit } from "canvaskit-wasm";

const require = createRequire(import.meta.url);

let singleton: Promise<CanvasKit> | undefined;

export function getCanvasKit(): Promise<CanvasKit> {
  singleton ??= import("canvaskit-wasm/full").then(({ default: init }) =>
    init({
      locateFile: (file: string) =>
        require.resolve(`canvaskit-wasm/bin/full/${file}`),
    }),
  );
  return singleton;
}
