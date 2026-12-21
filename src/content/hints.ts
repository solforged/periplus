import { config } from "../config";
import type { FrameTarget, HintMode } from "../shared/messages";
import { activate } from "./activate";
import { collectTargets, type Found, type Target } from "./collect";
import { deepElementFromPoint } from "./dom";
import { perform, request } from "./io";
import { hintLabels } from "./labels";
import { hud, overlay, releaseOverlay } from "./overlay";
import { finishScroll } from "./scroll";

interface Marker {
  label: string;
  target: Target | FrameTarget;
  el: HTMLElement;
}

interface Session {
  mode: HintMode;
  markers: Marker[];
  typed: string;
  container: HTMLElement;
}

const NOTHING = "Nothing to click here";

let session: Session | null = null;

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

/** While true, hints own the keyboard: every key goes to `hintKey`. */
export function isHinting(): boolean {
  return session !== null;
}

export function stopHints(): void {
  if (!session) return;
  session.container.remove();
  session = null;
  releaseOverlay();
}

/** Shows a marker for each of `targets`, labeled `prefix` plus a label of its own. */
function addMarkers(to: Session, targets: (Target | FrameTarget)[], labels: string[], prefix: string): void {
  const added = targets.map((target, i): Marker => {
    const label = prefix + labels[i]!;
    const el = document.createElement("div");
    el.className = "hint";
    el.style.left = `${Math.min(Math.max(target.left, 0), innerWidth - 24)}px`;
    el.style.top = `${Math.min(Math.max(target.top, 0), innerHeight - 16)}px`;
    el.textContent = label;
    if (__TEST__) el.setAttribute("data-periplus-hint", label);
    return { label, target, el };
  });
  to.markers.push(...added);
  to.container.append(...added.map((m) => m.el));
}

/** Adds hints for what is inside `embeds`, unless the hints have ended by the time it is known. */
async function addFrameHints(to: Session, embeds: Found["embeds"], prefix: string): Promise<void> {
  const reply = await request({ kind: "scanFrames", embeds: embeds.map(({ index, x, y, scale }) => ({ index, x, y, scale })) });
  if (session !== to) return;
  // An iframe cannot tell where it is covered or scrolled out of view out here.
  const targets = (reply.ok ? reply.value : []).filter((t) => {
    const hit = deepElementFromPoint(...t.point);
    return embeds.some((embed) => embed.el === hit);
  });
  if (targets.length === 0 && to.markers.length === 0) {
    stopHints();
    if (reply.ok) hud(NOTHING, 1500);
    return;
  }
  addMarkers(to, targets, hintLabels(targets.length, config.hintChars), prefix);
  render();
}

export function startHints(mode: HintMode): void {
  finishScroll(); // or the page would move away under the hints
  const { targets, embeds } = collectTargets();
  if (targets.length === 0 && embeds.length === 0) return hud(NOTHING, 1500);
  // Hints in iframes arrive a little later. Labels on screen must not change by then, so one label is
  // held back as the prefix of all of those.
  const reserve = targets.length > 0 && embeds.length > 0;
  const labels = hintLabels(targets.length + (reserve ? 1 : 0), config.hintChars);
  const prefix = reserve ? labels.pop()! : "";
  session = { mode, markers: [], typed: "", container: document.createElement("div") };
  addMarkers(session, targets, labels, "");
  overlay().append(session.container);
  if (embeds.length > 0) void addFrameHints(session, embeds, prefix);
}

/**
 * Narrows hints by typed label characters; activates on a full match. Swallows everything else, except
 * that a modified key ends the hints and returns false: it belongs to the page or the browser.
 */
export function hintKey(event: KeyboardEvent): boolean {
  if (!session) return false;
  if (event.ctrlKey || event.altKey || event.metaKey) {
    stopHints();
    return false;
  }
  if (event.key === "Escape") {
    stopHints();
    return true;
  }
  if (event.key === "Backspace") {
    if (session.typed === "") stopHints();
    else {
      session.typed = session.typed.slice(0, -1);
      render();
    }
    return true;
  }
  const ch = event.key.toLowerCase();
  if (ch.length !== 1 || !config.hintChars.includes(ch)) return true;
  const typed = session.typed + ch;
  const matching = session.markers.filter((m) => m.label.startsWith(typed));
  if (matching.length === 0) return true;
  const only = matching.length === 1 ? matching[0]! : null;
  if (only?.label === typed) {
    const { mode } = session;
    const { target } = only;
    stopHints();
    if ("frameId" in target) {
      void request({ kind: "activateInFrame", frameId: target.frameId, index: target.index, mode }).then((reply) => {
        if (reply.ok) perform(reply.value);
      });
    } else {
      perform(activate(target, mode));
    }
    return true;
  }
  session.typed = typed;
  render();
  return true;
}
