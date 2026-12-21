// Injected into an iframe when `f` finds it on screen (src/background/frames.ts). It only answers the
// service worker's calls: keys typed in an iframe belong to the iframe, except as noted below.
import { activate } from "../content/activate";
import { collectTargets, type Target } from "../content/collect";
import { deepActiveElement } from "../content/dom";
import type { Effect, Embed, FrameTarget, HintMode } from "../shared/messages";

interface FrameApi {
  buildId: string;
  /** Finds what to hint, in this frame's viewport coordinates. */
  scan(): { targets: Pick<FrameTarget, "left" | "top" | "point">[]; embeds: Embed[] };
  /** Activates the target at `index` of the last scan. */
  activate(index: number, mode: HintMode): Effect | null;
}

declare global {
  var __vimiumlike_frame: FrameApi | undefined;
}

/**
 * Once a hint has been used here, focus may have moved in, and the top frame no longer gets keys.
 * Escape the page did not handle gives them back.
 */
function returnKeyboard(event: KeyboardEvent): void {
  if (!event.isTrusted || event.key !== "Escape" || event.defaultPrevented) return;
  const active = deepActiveElement();
  if (active instanceof HTMLElement) active.blur();
  window.top?.focus();
}

if (globalThis.__vimiumlike_frame?.buildId !== __BUILD_ID__) {
  let targets: Target[] = [];
  globalThis.__vimiumlike_frame = {
    buildId: __BUILD_ID__,
    scan() {
      const found = collectTargets();
      targets = found.targets;
      return {
        targets: targets.map(({ left, top, point }) => ({ left, top, point })),
        embeds: found.embeds.map(({ index, x, y, scale }) => ({ index, x, y, scale })),
      };
    },
    activate(index, mode) {
      const target = targets[index];
      if (!target) return null;
      window.addEventListener("keydown", returnKeyboard);
      return activate(target, mode);
    },
  };
}
