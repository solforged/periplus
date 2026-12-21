// One host element in the top layer (popover), with a shadow root holding the HUD and hint markers.
// Styles go through a constructed stylesheet and CSSOM, which page CSP does not block.

const CSS = `
.hud {
  position: fixed; right: 8px; bottom: 8px; max-width: 60vw;
  font: 12px/1.4 ui-monospace, Menlo, monospace; color: #eee; background: rgb(28 28 30 / 0.92);
  padding: 3px 8px; border-radius: 4px; box-shadow: 0 1px 4px rgb(0 0 0 / 0.4);
  white-space: pre; overflow: hidden; text-overflow: ellipsis;
}
.hud[hidden], .hint[hidden] { display: none; }
.hint {
  position: fixed; font: bold 11px/1.25 ui-monospace, Menlo, monospace; color: #302505;
  background: linear-gradient(#fff785, #ffc542); border: 1px solid #c38a22; border-radius: 3px;
  padding: 0 3px; box-shadow: 0 1px 3px rgb(0 0 0 / 0.3); text-transform: uppercase; white-space: nowrap;
}
.hint .typed { opacity: 0.35; }
.find {
  position: fixed; left: 8px; bottom: 8px; display: flex; align-items: center; gap: 6px; pointer-events: auto;
  font: 13px/1.4 ui-monospace, Menlo, monospace; color: #eee; background: rgb(28 28 30 / 0.95);
  padding: 4px 10px; border-radius: 6px; box-shadow: 0 2px 8px rgb(0 0 0 / 0.4);
}
.find input { all: unset; width: 32ch; color: inherit; caret-color: #ffc542; }
.find .count { color: #a8a8a8; white-space: nowrap; }
`;

const HOST_STYLE = [
  "position: fixed",
  "inset: 0",
  "width: 100vw",
  "height: 100vh",
  "max-width: none",
  "max-height: none",
  "margin: 0",
  "padding: 0",
  "border: 0",
  "background: transparent",
  "overflow: visible",
  "pointer-events: none",
  "color-scheme: normal",
]
  .map((rule) => `${rule} !important`)
  .join(";");

let host: HTMLElement | null = null;
let root: ShadowRoot | null = null;
let hudEl: HTMLElement | null = null;
let hudTimer: number | undefined;

function ensure(): ShadowRoot {
  if (host?.isConnected && root) return root;
  host = document.createElement("periplus-overlay");
  host.setAttribute("popover", "manual");
  host.style.cssText = HOST_STYLE;
  root = host.attachShadow({ mode: __TEST__ ? "open" : "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  root.adoptedStyleSheets = [sheet];
  hudEl = document.createElement("div");
  hudEl.className = "hud";
  hudEl.hidden = true;
  if (__TEST__) hudEl.setAttribute("data-periplus-hud", "");
  root.append(hudEl);
  document.documentElement.append(host);
  return root;
}

/** Shows the overlay above everything, including dialogs and popovers opened since it was last shown. */
export function overlay(): ShadowRoot {
  const r = ensure();
  if (host!.matches(":popover-open")) host!.hidePopover();
  host!.showPopover();
  return r;
}

/** Hides the overlay once neither the HUD nor any other content (hint markers) is in it. */
export function releaseOverlay(): void {
  if (!host || !root || !host.matches(":popover-open")) return;
  if (hudEl?.hidden && root.childElementCount === 1) host.hidePopover();
}

/** Shows `text` in the HUD; hides after `ms` if given, otherwise until the next call. Empty text hides it. */
export function hud(text: string, ms?: number): void {
  clearTimeout(hudTimer);
  if (text === "") {
    if (hudEl) hudEl.hidden = true;
    releaseOverlay();
    return;
  }
  overlay();
  hudEl!.textContent = text;
  hudEl!.hidden = false;
  if (ms !== undefined) hudTimer = window.setTimeout(() => hud(""), ms);
}

/** True for events from inside the overlay (they are retargeted to the host outside the shadow root). */
export function isOverlayTarget(target: EventTarget | null): boolean {
  return host !== null && target === host;
}

export function removeOverlay(): void {
  clearTimeout(hudTimer);
  host?.remove();
  host = root = hudEl = null;
}
