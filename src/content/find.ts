// Find in page: a bar in the overlay, matches over the light DOM's text, painted with the CSS
// Custom Highlight API (no DOM changes). main.ts hides the bar's keyboard and input events from
// the page. The page can still read CSS.highlights, i.e. which ranges are highlighted.
import { request } from "./io";
import { hud, overlay, releaseOverlay } from "./overlay";
import { finishScroll } from "./scroll";

const ALL = "periplus-find";
const CURRENT = "periplus-find-current";
const MAX_MATCHES = 2000;

/** Elements whose text children never render as page text. */
const SKIP: Record<string, true> = { script: true, style: true, noscript: true, template: true, textarea: true, option: true };
/** Inline elements: text on either side of them reads as one run, so matches may span them. */
const INLINE: Record<string, true> = {
  a: true,
  abbr: true,
  b: true,
  bdi: true,
  bdo: true,
  cite: true,
  code: true,
  data: true,
  del: true,
  dfn: true,
  em: true,
  font: true,
  i: true,
  ins: true,
  kbd: true,
  label: true,
  mark: true,
  q: true,
  s: true,
  samp: true,
  small: true,
  span: true,
  strong: true,
  sub: true,
  sup: true,
  time: true,
  u: true,
  var: true,
};

/** All light-DOM text joined in document order, with "\n" between text from different blocks. */
interface TextIndex {
  text: string;
  nodes: Text[];
  /** Offset in `text` where each node's data starts. */
  starts: number[];
}

let query = "";
let ranges: Range[] = [];
let current = -1;
let bar: { root: HTMLElement; input: HTMLInputElement; count: HTMLElement } | null = null;
/** Whether find.css is in this document. Inserting it restyles the whole page, so it waits for the first search. */
let styled = false;

function buildIndex(): TextIndex {
  const nodes: Text[] = [];
  const starts: number[] = [];
  const parts: string[] = [];
  const blocks = new Map<Element, Element>();
  let length = 0;
  let lastBlock: Element | null = null;
  const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!(node instanceof Text) || !parent || SKIP[parent.localName] || node.data.length === 0) continue;
    let block = blocks.get(parent);
    if (!block) {
      block = parent;
      while (INLINE[block.localName] && block.parentElement) block = block.parentElement;
      blocks.set(parent, block);
    }
    if (lastBlock !== null && block !== lastBlock) {
      parts.push("\n");
      length += 1;
    }
    lastBlock = block;
    nodes.push(node);
    starts.push(length);
    parts.push(node.data);
    length += node.data.length;
  }
  return { text: parts.join(""), nodes, starts };
}

/** Index of the node containing text offset `pos`. */
function nodeAt(index: TextIndex, pos: number): number {
  let lo = 0;
  let hi = index.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (index.starts[mid]! <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Smartcase; whitespace in the query matches any whitespace run. Null for a blank query. */
function compile(q: string): RegExp | null {
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const source = words.map((w) => w.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")).join("\\s+");
  return new RegExp(source, /\p{Lu}/u.test(q) ? "gu" : "giu");
}

/** Rendered matches of `q` in the page as it is now, in document order. */
function search(q: string): Range[] {
  const re = compile(q);
  if (!re) return [];
  // Indexed afresh every time: a page may change at any moment, and offsets into old text would be wrong.
  const index = buildIndex();
  const found: Range[] = [];
  for (let m = re.exec(index.text); m && found.length < MAX_MATCHES; m = re.exec(index.text)) {
    // Blank-trimmed queries cannot start or end on a block separator, so both ends map to text nodes.
    const end = m.index + m[0].length;
    const a = nodeAt(index, m.index);
    const b = nodeAt(index, end - 1);
    const range = new Range();
    range.setStart(index.nodes[a]!, m.index - index.starts[a]!);
    range.setEnd(index.nodes[b]!, end - index.starts[b]!);
    if (range.getClientRects().length > 0) found.push(range); // skips display:none text
  }
  return found;
}

function paint(): void {
  CSS.highlights.set(ALL, new Highlight(...ranges));
  const now = ranges[current];
  CSS.highlights.set(CURRENT, now ? new Highlight(now) : new Highlight());
  if (bar) {
    bar.count.textContent = ranges.length ? `${current + 1}/${ranges.length}` : query.trim() ? "No matches" : "";
  }
}

/** Scrolls nested scrollers and the page so the range sits mid-view. */
function reveal(range: Range): void {
  for (let el = range.startContainer.parentElement; el; el = el.parentElement) {
    if (el === document.scrollingElement || el === document.body) continue;
    const scrollsY = el.scrollHeight > el.clientHeight + 1;
    const scrollsX = el.scrollWidth > el.clientWidth + 1;
    if (!scrollsY && !scrollsX) continue;
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    const r = range.getBoundingClientRect();
    if (scrollsY && /auto|scroll|overlay/.test(style.overflowY) && (r.top < box.top || r.bottom > box.bottom))
      el.scrollTop += r.top - box.top - box.height / 2;
    if (scrollsX && /auto|scroll|overlay/.test(style.overflowX) && (r.left < box.left || r.right > box.right))
      el.scrollLeft += r.left - box.left - box.width / 2;
  }
  const r = range.getBoundingClientRect();
  if (r.top < 0 || r.bottom > innerHeight) window.scrollBy({ top: r.top - innerHeight / 2, behavior: "instant" });
  if (r.left < 0 || r.right > innerWidth) window.scrollBy({ left: r.left - innerWidth / 2, behavior: "instant" });
}

/**
 * Selects the match (so it can be copied), focusing its link first so Enter follows it. A match in an
 * editor is only highlighted: selecting it would focus the editor, and the next key would overwrite it.
 */
function accept(range: Range): void {
  const selection = getSelection();
  selection?.removeAllRanges();
  // The previous match's link may still have focus, and Enter would follow it.
  if (document.activeElement instanceof HTMLAnchorElement) document.activeElement.blur();
  const parent = range.startContainer.parentElement;
  if (parent?.isContentEditable || range.endContainer.parentElement?.isContentEditable) return;
  const link = parent?.closest("a[href]");
  if (link instanceof HTMLElement) link.focus({ preventScroll: true });
  selection?.addRange(range.cloneRange());
}

/** First match at or after `anchor` in document order; without one, the first match not above the viewport. */
function startingMatch(anchor: Range | undefined): number {
  if (ranges.length === 0) return -1;
  const i = anchor
    ? ranges.findIndex((r) => r.compareBoundaryPoints(Range.START_TO_START, anchor) >= 0)
    : ranges.findIndex((r) => r.getBoundingClientRect().bottom >= 0);
  return i >= 0 ? i : 0;
}

/** While true, the bar has the keyboard, unless focus has left it. */
export function isFindOpen(): boolean {
  return bar !== null;
}

export function startFind(): void {
  finishScroll(); // searching starts from what is on screen
  if (!styled) {
    void request({ kind: "findStyles" }).then((reply) => {
      styled = reply.ok;
    });
  }
  const root = document.createElement("div");
  root.className = "find";
  const prompt = document.createElement("span");
  prompt.textContent = "/";
  const input = document.createElement("input");
  input.autocomplete = "off";
  input.spellcheck = false;
  const count = document.createElement("span");
  count.className = "count";
  if (__TEST__) {
    input.setAttribute("data-periplus-find", "");
    count.setAttribute("data-periplus-find-count", "");
  }
  root.append(prompt, input, count);
  overlay().append(root);
  bar = { root, input, count };
  input.focus();
}

/** The bar's text changed. */
export function onFindInput(): void {
  if (!bar) return;
  const anchor = ranges[current];
  query = bar.input.value;
  ranges = search(query);
  current = startingMatch(anchor);
  paint();
  if (current >= 0) reveal(ranges[current]!);
}

/** Closes the bar if it is open, keeping highlights. */
export function closeFind(): void {
  if (!bar) return;
  bar.root.remove();
  bar = null;
  releaseOverlay();
}

/** Removes highlights; the query stays for `n` and `N`. */
export function clearFind(): void {
  CSS.highlights.delete(ALL);
  CSS.highlights.delete(CURRENT);
  ranges = [];
  current = -1;
}

/** Keys while the bar has focus. True: handled here (prevent default); false: ordinary typing. */
export function findKey(event: KeyboardEvent): boolean {
  if (!bar) return false;
  if (event.key === "Escape" || (event.key === "Backspace" && bar.input.value === "")) {
    clearFind();
    closeFind();
    return true;
  }
  if (event.key === "Enter") {
    closeFind();
    const match = ranges[current];
    if (match) accept(match);
    return true;
  }
  // Keep focus in the bar; Tab would move it into the page.
  return event.key === "Tab";
}

/** Moves to the next or previous match of the last query. */
export function findNext(forward: boolean): void {
  if (!query.trim()) return hud("No search yet", 1500);
  finishScroll(); // or a jump still under way would leave the match again
  const selection = getSelection();
  // Ranges are live: if the current match was removed from the page, its range marks where it was.
  const anchor = ranges[current] ?? (selection?.rangeCount ? selection.getRangeAt(0) : undefined);
  ranges = search(query);
  if (ranges.length === 0) {
    clearFind();
    return hud(`No matches for “${query}”`, 2000);
  }
  let next: number;
  if (!anchor) next = startingMatch(undefined);
  else if (forward) next = ranges.findIndex((r) => r.compareBoundaryPoints(Range.START_TO_START, anchor) > 0);
  else next = ranges.findLastIndex((r) => r.compareBoundaryPoints(Range.START_TO_START, anchor) < 0);
  if (next < 0) {
    next = forward ? 0 : ranges.length - 1;
    hud(forward ? "Search wrapped to the top" : "Search wrapped to the bottom", 1200);
  }
  current = next;
  paint();
  reveal(ranges[current]!);
  accept(ranges[current]!);
}
