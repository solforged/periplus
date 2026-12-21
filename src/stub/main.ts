// Resident content script: top frame only, document_start. Kept small; link hints live in the
// engine, which is injected on first use. Rule: when unsure, a key belongs to the page.
import { config } from "../config";
import type { EngineApi, HintMode, Key, StubApi } from "../shared/api";
import type { Command } from "../shared/commands";
import { deepActiveElement, isTextEntry, ownsKeys } from "../shared/dom";
import { parseBackgroundMessage, type ContentRequest, type Reply } from "../shared/messages";
import { buildTrie, keyName, KeyMatcher } from "./keys";
import { hud, isOverlayTarget, overlay, releaseOverlay, removeOverlay } from "./overlay";
import { glideStart, glideStop, scrollBy, scrollToEdge, trackInteraction, type Axis } from "./scroll";

type Mode = "normal" | "insert" | "paused" | "hints" | "find";

/**
 * Events from the find bar are stopped before any page listener runs (ours are registered at
 * document_start), so the page sees neither the query nor keystrokes that would trigger its shortcuts.
 * Stopping propagation does not cancel the default action, so typing still edits the bar.
 */
const ISOLATED_EVENTS = [
  "keyup",
  "keypress",
  "beforeinput",
  "input",
  "compositionstart",
  "compositionupdate",
  "compositionend",
  "focusin",
  "focusout",
  "paste",
  "copy",
  "cut",
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
];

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

  /** The engine from this build, if it has been injected into this page. */
  const currentEngine = (): EngineApi | undefined => {
    const engine = globalThis.__vimiumlike_engine;
    return engine?.buildId === __BUILD_ID__ ? engine : undefined;
  };

  /** Enters an engine mode, injecting the engine first if needed. Keys typed meanwhile are queued for `start`. */
  const runEngine = (next: "hints" | "find", start: (engine: EngineApi, queued: Key[]) => void): void => {
    setMode(next);
    const engine = currentEngine();
    if (engine) return start(engine, []);
    engineQueue = [];
    void send({ kind: "loadEngine" }).then((reply) => {
      const queued = engineQueue ?? [];
      engineQueue = null;
      const loaded = currentEngine();
      if (!reply.ok || !loaded) {
        setMode("normal");
        return hud(reply.ok ? "Engine failed to load" : reply.error, 3000);
      }
      if (mode === next) start(loaded, queued);
    });
  };

  const startHints = (hintMode: HintMode): void =>
    runEngine("hints", (engine, queued) => {
      engine.startHints(hintMode);
      for (const key of queued) if (mode === "hints") engine.onKey(key);
    });

  const findAgain = (forward: boolean): void => {
    const engine = currentEngine();
    if (engine) engine.findNext(forward);
    else hud("No search yet", 1500);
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
    // Printable keys typed while the engine loads become the start of the query.
    find: () =>
      runEngine("find", (engine, queued) =>
        engine.startFind(
          queued
            .map((k) => k.key)
            .filter((k) => k.length === 1)
            .join(""),
        ),
      ),
    findNext: () => findAgain(true),
    findPrev: () => findAgain(false),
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
    if (mode === "hints" || mode === "find") {
      const key: Key = { key: event.key, modified: event.ctrlKey || event.altKey || event.metaKey };
      if (engineQueue) {
        if (!key.modified) {
          engineQueue.push(key);
          consume(event);
        }
        return;
      }
      const engine = currentEngine();
      if (mode === "hints") {
        if (engine?.onKey(key)) consume(event);
        return;
      }
      if (isOverlayTarget(event.target)) {
        if (engine?.onKey(key)) consume(event);
        else event.stopImmediatePropagation(); // typing: hidden from the page, still edits the bar
        return;
      }
      // Focus left the find bar (a click into the page): close it, then treat the key normally.
      engine?.closeFind();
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
      if (event.key === "Escape") {
        resetPending();
        currentEngine()?.clearFind();
      }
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

  const isolate = (event: Event): void => {
    if (!isOverlayTarget(event.target)) return;
    event.stopImmediatePropagation();
    if (event.type === "input") currentEngine()?.onFindInput();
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
    ...ISOLATED_EVENTS.map((type): [string, (event: never) => void, boolean] => [type, isolate, true]),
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
