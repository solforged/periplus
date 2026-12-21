// Resident content script: top frame only, document_start. Kept small; link hints live in the
// engine, which is injected on first use. Rule: when unsure, a key belongs to the page.
import { config } from "../config";
import type { HintMode, Key, StubApi } from "../shared/api";
import type { Command } from "../shared/commands";
import { deepActiveElement, isTextEntry, ownsKeys } from "../shared/dom";
import { parseBackgroundMessage, type ContentRequest, type Reply } from "../shared/messages";
import { buildTrie, keyName, KeyMatcher } from "./keys";
import { hud, overlay, releaseOverlay, removeOverlay } from "./overlay";
import { glideStart, glideStop, scrollBy, scrollToEdge, trackInteraction, type Axis } from "./scroll";

type Mode = "normal" | "insert" | "paused" | "hints";

const TEXT_FIELDS =
  'input:not([type=hidden]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly]), [contenteditable]:not([contenteditable="false"])';

function install(): void {
  const previous = globalThis.__vimiumlike_stub;
  if (previous?.buildId === __BUILD_ID__ && previous.alive()) return; // injected twice by one build
  previous?.teardown();

  let mode: Mode = "normal";
  let torn = false;
  const matcher = new KeyMatcher(buildTrie(config.keymap));
  /** KeyboardEvent.code of consumed keydowns, so the matching keyups are consumed too. */
  const swallowed = new Set<string>();
  /** Keys typed while the engine loads; replayed into it once it is ready. Null when not loading. */
  let engineQueue: Key[] | null = null;
  /** The Escape keydown that left insert mode; it must not also blur the focused field. */
  let leftInsertOn: KeyboardEvent | null = null;

  const markMode = (): void => {
    document.documentElement?.setAttribute("data-vl-mode", mode);
  };
  const setMode = (next: Mode): void => {
    mode = next;
    if (__TEST__) markMode();
  };

  const consume = (event: KeyboardEvent): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
    swallowed.add(event.code);
  };

  const resetPending = (): void => {
    if (!matcher.isPending) return;
    matcher.reset();
    hud("");
  };

  const send = async (request: ContentRequest): Promise<Reply> => {
    try {
      return ((await chrome.runtime.sendMessage(request)) as Reply | undefined) ?? { ok: false, error: "No reply" };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  const request = (req: ContentRequest): void => {
    void send(req).then((reply) => {
      if (!reply.ok) hud(reply.error, 3000);
    });
  };

  const copy = (text: string, done: string): void => {
    if (!window.isSecureContext) return hud("Copying needs an https page", 3000);
    navigator.clipboard.writeText(text).then(
      () => hud(done, 1500),
      (err: unknown) => hud(`Copy failed: ${err instanceof Error ? err.message : String(err)}`, 3000),
    );
  };

  const startHints = (hintMode: HintMode): void => {
    setMode("hints");
    const engine = globalThis.__vimiumlike_engine;
    if (engine?.buildId === __BUILD_ID__) return engine.startHints(hintMode);
    engineQueue = [];
    void send({ kind: "loadEngine" }).then((reply) => {
      const queued = engineQueue ?? [];
      engineQueue = null;
      const loaded = globalThis.__vimiumlike_engine;
      if (!reply.ok || loaded?.buildId !== __BUILD_ID__) {
        setMode("normal");
        return hud(reply.ok ? "Hint engine failed to load" : reply.error, 3000);
      }
      loaded.startHints(hintMode);
      for (const key of queued) if (mode === "hints") loaded.onKey(key);
    });
  };

  const focusFirstInput = (): void => {
    let first: HTMLElement | null = null;
    for (const el of document.querySelectorAll<HTMLElement>(TEXT_FIELDS)) {
      if (!isTextEntry(el) || !el.checkVisibility({ visibilityProperty: true })) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      if (r.bottom > 0 && r.top < innerHeight) return el.focus();
      first ??= el;
    }
    if (!first) return hud("No text field", 1500);
    first.focus();
    first.scrollIntoView({ block: "center" });
  };

  const step = (axis: Axis, dir: number, event: KeyboardEvent): void => {
    if (event.repeat) glideStart(axis, dir, event.code);
    else scrollBy(axis, dir * config.scrollStep);
  };

  const ACTIONS: Record<Command, (event: KeyboardEvent) => void> = {
    scrollDown: (e) => step("y", 1, e),
    scrollUp: (e) => step("y", -1, e),
    scrollLeft: (e) => step("x", -1, e),
    scrollRight: (e) => step("x", 1, e),
    scrollHalfDown: () => scrollBy("y", innerHeight / 2),
    scrollHalfUp: () => scrollBy("y", -innerHeight / 2),
    scrollTop: () => scrollToEdge("y", "start"),
    scrollBottom: () => scrollToEdge("y", "end"),
    hintOpen: () => startHints("open"),
    hintOpenNewTab: () => startHints("newTab"),
    hintYank: () => startHints("yank"),
    focusInput: focusFirstInput,
    yankUrl: () => copy(location.href, "Copied page URL"),
    historyBack: () => history.back(),
    historyForward: () => history.forward(),
    reload: () => location.reload(),
    tabNext: () => request({ kind: "tab", op: "next" }),
    tabPrev: () => request({ kind: "tab", op: "prev" }),
    tabClose: () => request({ kind: "tab", op: "close" }),
    tabRestore: () => request({ kind: "tab", op: "restore" }),
    tabNew: () => request({ kind: "tab", op: "new" }),
    omnibar: () => request({ kind: "omnibar", mode: "all" }),
    omnibarNewTab: () => request({ kind: "omnibar", mode: "allNewTab" }),
    omnibarTabs: () => request({ kind: "omnibar", mode: "tabs" }),
    omnibarBookmarks: () => request({ kind: "omnibar", mode: "bookmarks" }),
    help: () => request({ kind: "omnibar", mode: "help" }),
    insertMode: () => {
      setMode("insert");
      hud("-- INSERT --  Esc to leave");
    },
  };

  const onKeydown = (event: KeyboardEvent): void => {
    if (!event.isTrusted) return;
    if (!chrome.runtime?.id) return teardown(); // orphaned by an extension reload
    if (mode === "hints") {
      const key: Key = { key: event.key, modified: event.ctrlKey || event.altKey || event.metaKey };
      if (engineQueue) {
        if (!key.modified) {
          engineQueue.push(key);
          consume(event);
        }
      } else if (globalThis.__vimiumlike_engine?.onKey(key)) {
        consume(event);
      }
      return;
    }
    if (mode === "paused") return;
    if (mode === "insert") {
      if (event.key === "Escape") {
        leftInsertOn = event;
        setMode("normal");
        hud("");
      }
      return;
    }
    if (event.isComposing || event.keyCode === 229) return;
    const active = deepActiveElement();
    if (active && ownsKeys(active)) return resetPending();
    const name = keyName(event);
    if (name === null) {
      if (event.key === "Escape") resetPending();
      return;
    }
    const wasPending = matcher.isPending;
    const match = matcher.feed(name);
    if (match.kind === "none") return;
    consume(event);
    if (match.kind === "pending") return hud(match.keys);
    if (wasPending) hud("");
    ACTIONS[match.command](event);
  };

  /** Bubble phase: Escape the page did not handle leaves a text field, so keys work again. */
  const onKeydownLate = (event: KeyboardEvent): void => {
    if (!event.isTrusted || event.key !== "Escape" || event.defaultPrevented || event === leftInsertOn) return;
    if (mode !== "normal") return;
    const active = deepActiveElement();
    if (active instanceof HTMLElement && ownsKeys(active)) active.blur();
  };

  const onKeyup = (event: KeyboardEvent): void => {
    if (!event.isTrusted) return;
    glideStop(event.code);
    if (!swallowed.delete(event.code)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const onWindowBlur = (event: Event): void => {
    if (event.target !== window) return;
    glideStop();
    swallowed.clear();
  };

  const togglePause = (): void => {
    if (mode === "hints") globalThis.__vimiumlike_engine?.stop();
    resetPending();
    const paused = mode !== "paused";
    setMode(paused ? "paused" : "normal");
    hud(paused ? "Paused: keys go to the page" : "Resumed", 1500);
    request({ kind: "paused", paused });
  };

  /** Pulls focus out of iframes and fields so keys reach normal mode again. */
  const focusPage = (): void => {
    const deep = deepActiveElement();
    if (deep instanceof HTMLElement && deep !== document.body) deep.blur();
    const top = document.activeElement;
    if (top instanceof HTMLElement && top !== document.body) top.blur();
    window.focus();
    if (mode === "insert") setMode("normal");
    hud("Keys: vimiumlike", 1000);
  };

  const onMessage = (message: unknown, sender: chrome.runtime.MessageSender): undefined => {
    if (sender.id !== chrome.runtime.id || sender.tab) return; // only our service worker
    const parsed = parseBackgroundMessage(message);
    if (parsed?.kind === "togglePause") togglePause();
    else if (parsed?.kind === "focusPage") focusPage();
  };

  const listeners: [string, (event: never) => void, boolean][] = [
    ["keydown", onKeydown, true],
    ["keydown", onKeydownLate, false],
    ["keyup", onKeyup, true],
    ["mousedown", trackInteraction, true],
    ["focusin", resetPending, true],
    ["blur", onWindowBlur, true],
  ];

  const teardown = (): void => {
    if (torn) return;
    torn = true;
    for (const [type, fn, capture] of listeners) window.removeEventListener(type, fn as EventListener, capture);
    chrome.runtime?.onMessage.removeListener(onMessage);
    if (mode === "hints") globalThis.__vimiumlike_engine?.stop();
    glideStop();
    removeOverlay();
    if (globalThis.__vimiumlike_stub === api) globalThis.__vimiumlike_stub = undefined;
  };

  const api: StubApi = {
    buildId: __BUILD_ID__,
    alive: () => !torn && chrome.runtime?.id !== undefined,
    teardown,
    overlay,
    releaseOverlay,
    hud,
    copy,
    send,
    engineDone: () => setMode("normal"),
  };
  globalThis.__vimiumlike_stub = api;

  for (const [type, fn, capture] of listeners) window.addEventListener(type, fn as EventListener, capture);
  chrome.runtime.onMessage.addListener(onMessage);
  if (__TEST__) {
    if (document.documentElement) markMode();
    else document.addEventListener("readystatechange", markMode, { once: true });
  }
}

install();
