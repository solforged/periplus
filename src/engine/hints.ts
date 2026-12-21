import { config } from "../config";
import type { HintMode, Key } from "../shared/api";
import { activate } from "./activate";
import { collectTargets, type Target } from "./collect";
import { hintLabels } from "./labels";

interface Marker {
  label: string;
  target: Target;
  el: HTMLElement;
}

let session: { mode: HintMode; markers: Marker[]; typed: string; container: HTMLElement } | null = null;

function render(): void {
  if (!session) return;
  const { typed } = session;
  for (const m of session.markers) {
    m.el.hidden = !m.label.startsWith(typed);
    if (m.el.hidden) continue;
    const done = document.createElement("span");
    done.className = "typed";
    done.textContent = typed;
    m.el.replaceChildren(done, m.label.slice(typed.length));
  }
}

export function stop(): void {
  if (!session) return;
  session.container.remove();
  session = null;
  const stub = globalThis.__vimiumlike_stub;
  stub?.releaseOverlay();
  stub?.engineDone();
}

export function startHints(mode: HintMode): void {
  session?.container.remove();
  session = null;
  const stub = globalThis.__vimiumlike_stub!;
  const targets = collectTargets();
  if (targets.length === 0) {
    stub.hud("Nothing to click here", 1500);
    stub.engineDone();
    return;
  }
  const labels = hintLabels(targets.length, config.hintChars);
  const container = document.createElement("div");
  const markers = targets.map((target, i): Marker => {
    const label = labels[i]!;
    const el = document.createElement("div");
    el.className = "hint";
    el.style.left = `${Math.min(target.left, innerWidth - 24)}px`;
    el.style.top = `${Math.min(target.top, innerHeight - 16)}px`;
    el.textContent = label;
    if (__TEST__) el.setAttribute("data-vl-hint", label);
    return { label, target, el };
  });
  container.append(...markers.map((m) => m.el));
  stub.overlay().append(container);
  session = { mode, markers, typed: "", container };
}

/** Narrows hints by typed label characters; activates on a full match. Swallows everything else. */
export function onKey(key: Key): boolean {
  if (!session) return false;
  if (key.modified) {
    stop();
    return false;
  }
  if (key.key === "Escape") {
    stop();
    return true;
  }
  if (key.key === "Backspace") {
    if (session.typed === "") stop();
    else {
      session.typed = session.typed.slice(0, -1);
      render();
    }
    return true;
  }
  const ch = key.key.toLowerCase();
  if (ch.length !== 1 || !config.hintChars.includes(ch)) return true;
  const typed = session.typed + ch;
  const matching = session.markers.filter((m) => m.label.startsWith(typed));
  if (matching.length === 0) return true;
  const only = matching.length === 1 ? matching[0]! : null;
  if (only?.label === typed) {
    const { mode } = session;
    stop();
    activate(only.target, mode);
    return true;
  }
  session.typed = typed;
  render();
  return true;
}
