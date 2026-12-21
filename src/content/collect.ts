// Finds what to hint: semantic controls plus cursor:pointer regions, visible in the viewport and not
// covered by something else. A selector finds the controls anywhere in the document. Only computed
// styles reveal cursor:pointer, so that search skips subtrees that are off screen.
import type { Embed } from "../shared/messages";
import { composedParent, deepElementFromPoint, shadowRootOf } from "./dom";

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

export interface Found {
  targets: Target[];
  /** Iframes on screen; hinting what is in them is up to a script in there. */
  embeds: (Embed & { el: HTMLIFrameElement })[];
}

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
  "iframe",
  ...CLICKABLE_ROLES.map((role) => `[role~="${role}"]`),
].join(",");

const MIN_SIZE = 3;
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

/** Null for iframes in shadow roots: browsers leave those out of the frame list. */
function embedOf(el: HTMLIFrameElement): Found["embeds"][number] | null {
  let index = 0;
  while (index < window.length && window[index] !== el.contentWindow) index++;
  if (index === window.length) return null;
  const r = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const scale = r.width / el.offsetWidth;
  const x = r.left + (el.clientLeft + parseFloat(style.paddingLeft)) * scale;
  const y = r.top + (el.clientTop + parseFloat(style.paddingTop)) * scale;
  return { el, index, x, y, scale };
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

export function collectTargets(): Found {
  const vw = innerWidth;
  const vh = innerHeight;
  const found = new Map<Element, Target>();
  const add = (el: Element): void => {
    const box = visibleBox(el, vw, vh);
    if (box && el.checkVisibility(VISIBILITY))
      found.set(el, { el, ...box, point: [(box.left + box.right) / 2, (box.top + box.bottom) / 2] });
  };

  /** Script-driven controls with no semantics: the outermost cursor:pointer element of a region. */
  const isPointerRegion = (el: Element, r: DOMRect): boolean => {
    if (el === document.body || el === document.documentElement) return false;
    if (r.width < MIN_SIZE || r.height < MIN_SIZE) return false;
    if (r.width * r.height > vw * vh * 0.5) return false; // page-sized containers are not controls
    if (getComputedStyle(el).cursor !== "pointer") return false;
    const parent = el.parentElement;
    if (parent && getComputedStyle(parent).cursor === "pointer") return false;
    return el.closest(SELECTOR) === null;
  };

  const offScreen = (r: DOMRect): boolean => r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw;
  const walked = new Set<Element>();
  /** Adds the pointer regions under `el`, and everything in shadow roots there, unless `el` is off screen. */
  const walk = (el: Element): void => {
    if (walked.has(el)) return;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) {
      // Zero-size wrappers and display: contents can have visible children.
      if (getComputedStyle(el).display === "none") return;
    } else if (offScreen(r)) {
      // Content overflows to the right and below, e.g. out of a body that is one viewport high.
      const right = r.left + Math.max(r.width, el.scrollWidth);
      const bottom = r.top + Math.max(r.height, el.scrollHeight);
      if (r.top >= vh || r.left >= vw || bottom <= 0 || right <= 0) return;
    } else if (isPointerRegion(el, r)) {
      add(el);
    }
    walked.add(el);
    const shadow = shadowRootOf(el);
    if (shadow) {
      for (const control of shadow.querySelectorAll(SELECTOR)) add(control);
      for (let child = shadow.firstElementChild; child; child = child.nextElementSibling) walk(child);
    }
    for (let child = el.firstElementChild; child; child = child.nextElementSibling) walk(child);
  };

  for (const el of document.querySelectorAll(SELECTOR)) add(el);
  walk(document.documentElement);
  // A fixed panel can be on screen while its ancestors are not. A visible control in a skipped area
  // gives it away: walk from the outermost on-screen ancestor of that control.
  for (const el of found.keys()) {
    if (walked.has(el)) continue;
    let top = el;
    for (let node = composedParent(el); node && !(node instanceof Element && walked.has(node)); node = composedParent(node)) {
      if (node instanceof Element && !offScreen(node.getBoundingClientRect())) top = node;
    }
    walk(top);
  }

  const embeds: Found["embeds"] = [];
  for (const el of found.keys()) {
    if (!(el instanceof HTMLIFrameElement)) continue;
    found.delete(el);
    const embed = embedOf(el);
    if (embed) embeds.push(embed);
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
  return { targets: reachable.sort((a, b) => a.top - b.top || a.left - b.left), embeds };
}
