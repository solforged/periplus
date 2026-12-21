import { config } from "../config";
import { composedParent, deepActiveElement } from "../shared/dom";

export type Axis = "x" | "y";

/** Pixels per second while a scroll key is held. */
const GLIDE_SPEED = config.scrollStep * 20;
const SCAN_BUDGET_MS = 30;

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let lastInteracted: WeakRef<Element> | null = null;
let fallback: WeakRef<Element> | null = null;
let glide: { code: string; raf: number } | null = null;

/** Remembers where the user last clicked, so scrolling follows the region they are working in. */
export function trackInteraction(event: Event): void {
  const target = event.composedPath()[0];
  if (target instanceof Element) lastInteracted = new WeakRef(target);
}

function viewportBlocked(): boolean {
  const html = getComputedStyle(document.documentElement).overflowY;
  const body = document.body ? getComputedStyle(document.body).overflowY : "visible";
  return html === "hidden" || html === "clip" || body === "hidden" || body === "clip";
}

/** Whether `el` can scroll along `axis` in direction `dir` (0: at all). */
function canScroll(el: Element, axis: Axis, dir: number): boolean {
  const range = axis === "y" ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
  if (range < 2) return false;
  if (el === document.scrollingElement) {
    if (viewportBlocked()) return false;
  } else {
    const style = getComputedStyle(el);
    const overflow = axis === "y" ? style.overflowY : style.overflowX;
    if (overflow !== "auto" && overflow !== "scroll" && overflow !== "overlay") return false;
  }
  const position = axis === "y" ? el.scrollTop : el.scrollLeft;
  return dir > 0 ? position < range - 1 : dir < 0 ? position > 0 : true;
}

/** The scrollable element with the largest visible area, scanned within a time budget. */
function largestScrollable(axis: Axis, dir: number): Element | null {
  const deadline = performance.now() + SCAN_BUDGET_MS;
  let best: Element | null = null;
  let bestArea = 0;
  const all = document.querySelectorAll("*");
  for (let i = 0; i < all.length; i++) {
    if ((i & 255) === 0 && performance.now() > deadline) break;
    const el = all[i]!;
    if (el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1) continue;
    const r = el.getBoundingClientRect();
    const area =
      Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) *
      Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    if (area > bestArea && canScroll(el, axis, dir)) {
      best = el;
      bestArea = area;
    }
  }
  return best;
}

function findScroller(axis: Axis, dir: number): Element | null {
  const active = deepActiveElement();
  const start = active && active !== document.body && active !== document.documentElement ? active : lastInteracted?.deref();
  for (let node: Node | null = start ?? null; node; node = composedParent(node)) {
    if (node instanceof Element && canScroll(node, axis, dir)) return node;
  }
  const page = document.scrollingElement;
  if (page && canScroll(page, axis, dir)) return page;
  const cached = fallback?.deref();
  if (cached?.isConnected && canScroll(cached, axis, dir)) return cached;
  const found = largestScrollable(axis, dir);
  fallback = found ? new WeakRef(found) : null;
  return found;
}

export function scrollBy(axis: Axis, delta: number): void {
  findScroller(axis, Math.sign(delta))?.scrollBy({
    [axis === "y" ? "top" : "left"]: delta,
    behavior: reducedMotion.matches ? "instant" : "smooth",
  });
}

export function scrollToEdge(axis: Axis, edge: "start" | "end"): void {
  const el = findScroller(axis, edge === "end" ? 1 : -1);
  if (!el) return;
  const target = edge === "end" ? (axis === "y" ? el.scrollHeight : el.scrollWidth) : 0;
  el.scrollTo({ [axis === "y" ? "top" : "left"]: target, behavior: reducedMotion.matches ? "instant" : "smooth" });
}

/** Scrolls continuously while the key with `code` is held; stopped by `glideStop`. */
export function glideStart(axis: Axis, dir: number, code: string): void {
  if (glide?.code === code) return;
  glideStop();
  const el = findScroller(axis, dir);
  if (!el) return;
  const prop = axis === "y" ? "top" : "left";
  let last = performance.now();
  const state = { code, raf: 0 };
  const frame = (now: number): void => {
    el.scrollBy({ [prop]: (dir * GLIDE_SPEED * (now - last)) / 1000, behavior: "instant" });
    last = now;
    state.raf = requestAnimationFrame(frame);
  };
  state.raf = requestAnimationFrame(frame);
  glide = state;
}

/** Stops gliding; with a `code`, only if that key started it. */
export function glideStop(code?: string): void {
  if (!glide || (code !== undefined && glide.code !== code)) return;
  cancelAnimationFrame(glide.raf);
  glide = null;
}
