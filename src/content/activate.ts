import { isOpenableUrl, type Effect, type HintMode } from "../shared/messages";
import type { Target } from "./collect";
import { isTextEntry } from "./dom";

const IS_MAC = /Mac/.test(navigator.userAgent);

/** Dispatches the event sequence of a real mouse click at `point`. False if the page canceled the click. */
function click(el: Element, [x, y]: [number, number], newTab: boolean): boolean {
  const base: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: x,
    clientY: y,
    ...(newTab ? (IS_MAC ? { metaKey: true } : { ctrlKey: true }) : {}),
  };
  const pointer: PointerEventInit = { ...base, pointerId: 1, pointerType: "mouse", isPrimary: true };
  el.dispatchEvent(new PointerEvent("pointerover", pointer));
  el.dispatchEvent(new MouseEvent("mouseover", base));
  el.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, buttons: 1 }));
  const focusAllowed = el.dispatchEvent(new MouseEvent("mousedown", { ...base, buttons: 1 }));
  // Focus in an iframe would take the keyboard away from the top frame, and with it every command.
  if (focusAllowed && window === window.top && el instanceof HTMLElement) el.focus({ preventScroll: true });
  el.dispatchEvent(new PointerEvent("pointerup", pointer));
  el.dispatchEvent(new MouseEvent("mouseup", base));
  return el.dispatchEvent(new MouseEvent("click", { ...base, detail: 1 }));
}

/** Activates `target`, in the top frame or an iframe. Returns what is left for the top frame to do. */
export function activate(target: Target, mode: HintMode): Effect | null {
  const { el } = target;
  const link = el.closest("a[href], area[href]");
  const url = link instanceof HTMLAnchorElement || link instanceof HTMLAreaElement ? link.href : null;

  if (mode === "yank") {
    return url
      ? { kind: "copy", text: url, done: "Copied link" }
      : { kind: "copy", text: el.textContent?.trim() ?? "", done: "Copied text" };
  }
  if (mode === "newTab" && url && isOpenableUrl(url)) return { kind: "open", url };
  // Synthetic mouse events do not focus text fields or open native pickers.
  if (el instanceof HTMLElement && isTextEntry(el)) {
    el.focus();
    return null;
  }
  if (el instanceof HTMLSelectElement) {
    el.focus();
    try {
      el.showPicker();
      return null;
    } catch (err) {
      return { kind: "notice", text: `Could not open the list: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  const followed = click(el, target.point, mode === "newTab");
  // Browsers do not let an iframe of another site navigate the top frame without a real click in it.
  if (followed && url && window !== window.top) {
    const name = (link?.getAttribute("target") ?? document.querySelector("base[target]")?.getAttribute("target"))?.toLowerCase();
    if (name === "_top" || (name === "_parent" && window.parent === window.top)) return { kind: "navigate", url };
  }
  return null;
}
