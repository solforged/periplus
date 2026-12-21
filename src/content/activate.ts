import { isOpenableUrl } from "../shared/messages";
import type { Target } from "./collect";
import { isTextEntry } from "./dom";
import { copy, request } from "./io";
import { hud } from "./overlay";

export type HintMode = "open" | "newTab" | "yank";

const IS_MAC = /Mac/.test(navigator.userAgent);

/** Dispatches the event sequence of a real mouse click at `point`. */
function click(el: Element, [x, y]: [number, number], newTab: boolean): void {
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
  if (focusAllowed && el instanceof HTMLElement) el.focus({ preventScroll: true });
  el.dispatchEvent(new PointerEvent("pointerup", pointer));
  el.dispatchEvent(new MouseEvent("mouseup", base));
  el.dispatchEvent(new MouseEvent("click", { ...base, detail: 1 }));
}

export function activate(target: Target, mode: HintMode): void {
  const { el } = target;
  const link = el.closest("a[href], area[href]");
  const url = link instanceof HTMLAnchorElement || link instanceof HTMLAreaElement ? link.href : null;

  if (mode === "yank") {
    if (url) copy(url, "Copied link");
    else copy(el.textContent?.trim() ?? "", "Copied text");
    return;
  }
  if (mode === "newTab" && url && isOpenableUrl(url)) {
    void request({ kind: "openUrl", url });
    return;
  }
  // Synthetic mouse events do not focus text fields or open native pickers.
  if (el instanceof HTMLElement && isTextEntry(el)) return el.focus();
  if (el instanceof HTMLSelectElement) {
    el.focus();
    try {
      el.showPicker();
    } catch (err) {
      hud(`Could not open the list: ${err instanceof Error ? err.message : String(err)}`, 3000);
    }
    return;
  }
  click(el, target.point, mode === "newTab");
}
