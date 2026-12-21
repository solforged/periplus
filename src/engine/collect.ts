// Finds what to hint: semantic controls plus cursor:pointer regions, visible in the viewport and
// not covered by something else. One pass per root, positions read before styles, time-budgeted.
import { composedParent, shadowRootOf } from "../shared/dom";

export interface Target {
  el: Element;
  /** Visible box in viewport coordinates, clipped to the viewport. */
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** Where to dispatch synthetic mouse events: a point verified to hit the element when possible. */
  point: [number, number];
}

type Box = Pick<Target, "left" | "top" | "right" | "bottom">;

const CLICKABLE_ROLES = [
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "treeitem",
  "combobox",
  "textbox",
  "searchbox",
  "slider",
  "spinbutton",
];

const SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([type=hidden]):not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "label",
  "[onclick]",
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex^="-"])',
  '[jsaction*="click"]',
  "video[controls]",
  "audio[controls]",
  ...CLICKABLE_ROLES.map((role) => `[role~="${role}"]`),
].join(",");

const MIN_SIZE = 3;
const POINTER_BUDGET_MS = 25;
const OCCLUSION_BUDGET_MS = 40;
/** Ancestors this close to a descendant's box make the descendant a duplicate hint. */
const SAME_BOX_PX = 4;
const VISIBILITY: CheckVisibilityOptions = { opacityProperty: true, visibilityProperty: true };

function clip(r: DOMRect, vw: number, vh: number): Box | null {
  if (r.width < MIN_SIZE || r.height < MIN_SIZE) return null;
  const box = { left: Math.max(r.left, 0), top: Math.max(r.top, 0), right: Math.min(r.right, vw), bottom: Math.min(r.bottom, vh) };
  return box.right - box.left >= MIN_SIZE && box.bottom - box.top >= MIN_SIZE ? box : null;
}

/** First on-screen box of `el`; zero-size wrappers (display: contents, links around floats) use a child's box. */
function visibleBox(el: Element, vw: number, vh: number): Box | null {
  for (const r of el.getClientRects()) {
    const box = clip(r, vw, vh);
    if (box) return box;
  }
  for (let child = el.firstElementChild, n = 0; child && n < 3; child = child.nextElementSibling, n++) {
    for (const r of child.getClientRects()) {
      const box = clip(r, vw, vh);
      if (box) return box;
    }
  }
  return null;
}

function deepElementFromPoint(x: number, y: number): Element | null {
  let el = document.elementFromPoint(x, y);
  while (el) {
    const inner = shadowRootOf(el)?.elementFromPoint(x, y);
    if (!inner || inner === el) return el;
    el = inner;
  }
  return el;
}

function isWithin(node: Node, ancestor: Element): boolean {
  for (let n: Node | null = node; n; n = composedParent(n)) if (n === ancestor) return true;
  return false;
}

/** A point inside `t` where a click would actually land on it, or null if it is covered. */
function reachablePoint(t: Target): [number, number] | null {
  const probes: [number, number][] = [
    [(t.left + t.right) / 2, (t.top + t.bottom) / 2],
    [t.left + 2, t.top + 2],
    [t.right - 2, t.bottom - 2],
  ];
  for (const [x, y] of probes) {
    const hit = deepElementFromPoint(x, y);
    if (hit && isWithin(hit, t.el)) return [x, y];
  }
  return null;
}

export function collectTargets(): Target[] {
  const vw = innerWidth;
  const vh = innerHeight;
  const roots: (Document | ShadowRoot)[] = [document];
  const candidates = new Set<Element>();
  const all: Element[] = [];
  for (let i = 0; i < roots.length; i++) {
    const root = roots[i]!;
    for (const el of root.querySelectorAll(SELECTOR)) candidates.add(el);
    for (const el of root.querySelectorAll("*")) {
      all.push(el);
      const shadow = shadowRootOf(el);
      if (shadow) roots.push(shadow);
    }
  }

  const found = new Map<Element, Target>();
  const add = (el: Element): void => {
    const box = visibleBox(el, vw, vh);
    if (box && el.checkVisibility(VISIBILITY))
      found.set(el, { el, ...box, point: [(box.left + box.right) / 2, (box.top + box.bottom) / 2] });
  };
  for (const el of candidates) add(el);

  // Script-driven controls with no semantics: the outermost cursor:pointer element of a region.
  const pointerDeadline = performance.now() + POINTER_BUDGET_MS;
  for (let i = 0; i < all.length; i++) {
    if ((i & 127) === 0 && performance.now() > pointerDeadline) break;
    const el = all[i]!;
    if (candidates.has(el) || el === document.body || el === document.documentElement) continue;
    const r = el.getBoundingClientRect();
    if (r.width < MIN_SIZE || r.height < MIN_SIZE || r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) continue;
    if (r.width * r.height > vw * vh * 0.5) continue; // page-sized containers are not controls
    if (getComputedStyle(el).cursor !== "pointer") continue;
    const parent = el.parentElement;
    if (parent && getComputedStyle(parent).cursor === "pointer") continue;
    if (!el.closest(SELECTOR)) add(el);
  }

  // Drop duplicates: a descendant with (nearly) its ancestor's box, and labels whose control is hinted.
  const kept: Target[] = [];
  for (const t of found.values()) {
    if (t.el instanceof HTMLLabelElement && t.el.control && found.has(t.el.control)) continue;
    let duplicate = false;
    let node = composedParent(t.el);
    for (let depth = 0; node && depth < 6 && !duplicate; depth++, node = composedParent(node)) {
      const a = node instanceof Element ? found.get(node) : undefined;
      duplicate =
        a !== undefined &&
        Math.abs(a.left - t.left) <= SAME_BOX_PX &&
        Math.abs(a.top - t.top) <= SAME_BOX_PX &&
        Math.abs(a.right - t.right) <= SAME_BOX_PX &&
        Math.abs(a.bottom - t.bottom) <= SAME_BOX_PX;
    }
    if (!duplicate) kept.push(t);
  }

  // Occlusion: keep targets a click would reach. Past the budget, keep the rest unverified.
  const occlusionDeadline = performance.now() + OCCLUSION_BUDGET_MS;
  const reachable: Target[] = [];
  for (const t of kept) {
    // Image-map areas hit-test as their <img>, and the budget bounds huge pages.
    if (t.el instanceof HTMLAreaElement || performance.now() > occlusionDeadline) {
      reachable.push(t);
      continue;
    }
    const point = reachablePoint(t);
    if (point) reachable.push({ ...t, point });
  }
  return reachable.sort((a, b) => a.top - b.top || a.left - b.left);
}
