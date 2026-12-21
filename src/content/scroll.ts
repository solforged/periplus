import { config } from "../config";
import { composedParent, deepActiveElement } from "./dom";

export type Axis = "x" | "y";

/** The distance left shrinks to 1/e in this time: scrolls land softly, and long ones take little longer. */
const EASE_MS = 30;
/**
 * A key down for longer than this keeps scrolling. A step moves at an even speed until then, and only
 * then eases out: easing at once would nearly stop the page just before a held key scrolls on.
 */
const HOLD_MS = 100;
/** The longest time one frame accounts for, so the page does not leap after a stall. */
const MAX_FRAME_MS = 50;
const SCAN_BUDGET_MS = 30;

interface Motion {
  el: Element;
  axis: Axis;
  /** Which way the page may move now: 1 or -1. */
  dir: number;
  /** Signed distance left. Against `dir` when a snap point took the page further than asked: a held key makes up for it first. */
  rest: number;
  /** For jumps, the position to end at whatever the page does meanwhile. */
  to: number | null;
  /** When the even speed of a step ends (see HOLD_MS). */
  evenUntil: number;
  /** The key that is down; after `evenUntil` it adds `velocity` (signed, pixels per second) to `rest`. */
  hold: { code: string; velocity: number } | null;
}

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let lastInteracted: WeakRef<Element> | null = null;
let fallback: WeakRef<Element> | null = null;
let motion: Motion | null = null;
let raf = 0;
let lastFrame = 0;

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

/** Scrolls by `delta` at once and returns how far that went: limits, snap points, and whole pixels change it. */
function move(el: Element, axis: Axis, delta: number): number {
  const position = axis === "y" ? "scrollTop" : "scrollLeft";
  const before = el[position];
  el.scrollBy({ [axis === "y" ? "top" : "left"]: delta, behavior: "instant" });
  return el[position] - before;
}

/**
 * Smooth scrolling is done here because the browser's own takes up to 1.5 s, cannot be told to go faster,
 * and loses the rest of a step when the next one starts.
 */
function frame(now: number): void {
  if (!motion) return;
  const { el, axis, to, evenUntil, hold } = motion;
  const elapsed = Math.min(now - lastFrame, MAX_FRAME_MS);
  lastFrame = now;
  if (to !== null) motion.rest = to - (axis === "y" ? el.scrollTop : el.scrollLeft);
  if (hold && now > evenUntil) {
    motion.dir = Math.sign(hold.velocity);
    motion.rest += (hold.velocity * elapsed) / 1000;
  }
  const { dir } = motion;
  const ahead = motion.rest * dir;
  if (ahead > 0) {
    const pace = Math.max(evenUntil - now, 0) + EASE_MS;
    const share = reducedMotion.matches ? 1 : 1 - Math.exp(-elapsed / pace);
    const eased = Math.max(ahead * share, 1, 1 / devicePixelRatio); // less than a device pixel would not move
    const moved = move(el, axis, dir * (ahead - eased < 1 ? ahead : eased));
    motion.rest = moved === 0 ? 0 : motion.rest - moved;
  }
  if (!motion.hold && motion.rest * dir < 1) motion = null;
  else raf = requestAnimationFrame(frame);
}

function start(next: Motion): void {
  motion = next;
  lastFrame = performance.now() - 16; // so the first frame already moves
  raf = requestAnimationFrame(frame);
}

/** Takes the page to where the running scroll would end. */
export function finishScroll(): void {
  if (!motion) return;
  const { el, axis, dir, rest } = motion;
  cancelAnimationFrame(raf);
  motion = null;
  if (rest * dir > 0) move(el, axis, rest);
}

/** Scrolls by `distance`, and on at `velocity` for as long as the key with `code` stays down. Both are signed. */
function scrollStep(axis: Axis, distance: number, velocity: number, code: string): void {
  if (motion?.hold?.code === code) return; // key repeat
  const hold = { code, velocity };
  const evenUntil = performance.now() + HOLD_MS;
  if (motion?.axis === axis && motion.to === null) {
    motion.rest += distance;
    motion.dir = Math.sign(motion.rest);
    motion.evenUntil = evenUntil;
    motion.hold = hold;
    return;
  }
  finishScroll();
  const dir = Math.sign(distance);
  const el = findScroller(axis, dir);
  if (el) start({ el, axis, dir, rest: distance, to: null, evenUntil, hold });
}

export function scrollLine(axis: Axis, dir: number, code: string): void {
  scrollStep(axis, dir * config.scrollStep, dir * config.scrollStep * 20, code);
}

export function scrollHalfPage(dir: number, code: string): void {
  scrollStep("y", (dir * innerHeight) / 2, dir * innerHeight * 3, code);
}

export function scrollToEdge(edge: "top" | "bottom"): void {
  const dir = edge === "bottom" ? 1 : -1;
  const el = findScroller("y", dir);
  if (!el) return;
  finishScroll();
  const to = edge === "bottom" ? el.scrollHeight - el.clientHeight : 0;
  start({ el, axis: "y", dir, rest: to - el.scrollTop, to, evenUntil: 0, hold: null });
}

/** The scroll key was let go: the page comes to rest. With a `code`, only if it is that key. */
export function releaseScroll(code?: string): void {
  if (!motion?.hold || (code !== undefined && motion.hold.code !== code)) return;
  motion.hold = null;
  if (motion.rest * motion.dir < 0) motion.rest = 0;
}
