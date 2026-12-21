// The content script: top frame only, document_start. Rule: when unsure, a key belongs to the page.
import { config } from "../config";
import type { Command } from "../shared/commands";
import { matchPatternRegExp } from "../shared/match";
import { parseBackgroundMessage } from "../shared/messages";
import { deepActiveElement, isTextEntry, ownsKeys } from "./dom";
import { clearFind, closeFind, findKey, findNext, isFindOpen, onFindInput, startFind } from "./find";
import { hintKey, isHinting, startHints, stopHints } from "./hints";
import { copy, request } from "./io";
import { buildTrie, keyName, KeyMatcher } from "./keys";
import { hud, isOverlayTarget, removeOverlay } from "./overlay";
import { releaseScroll, scrollHalfPage, scrollLine, scrollToEdge, trackInteraction } from "./scroll";

/** Left in the isolated world so that the content script of a newer build can replace this one. */
interface Installed {
  buildId: string;
  /** False once torn down or orphaned by an extension reload. */
  alive(): boolean;
  teardown(): void;
}

declare global {
  var __vimiumlike: Installed | undefined;
  /** True in `--test` builds: open shadow roots and data-vl-* attributes for the e2e harness. */
  const __TEST__: boolean;
  /** Names the sources and settings the build was made from. */
  const __BUILD_ID__: string;
}

/** What keys do unless hints or the find bar are open: those take the keyboard, and know when they are. */
type Mode = "normal" | "insert" | "paused";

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
  const previous = globalThis.__vimiumlike;
  if (previous?.buildId === __BUILD_ID__ && previous.alive()) return; // injected twice by one build
  previous?.teardown();

  let mode: Mode = "normal";
  let torn = false;
  const matcher = new KeyMatcher(buildTrie(config.keymap));
  /** On a site whose own shortcuts come first: the keys that always go to the page. */
  let pageKeys: string | null = null;
  for (const [pattern, site] of Object.entries(config.sites))
    if (site !== "off" && matchPatternRegExp(pattern).test(location.href)) pageKeys = (pageKeys ?? "") + site.pageKeys;
  /** On such a site: the next command is ours even so. */
  let borrowed = false;
  /** KeyboardEvent.code of consumed keydowns, so the matching keyups are consumed too. */
  const swallowed = new Set<string>();
  /** The Escape keydown that left insert mode; it must not also blur the focused field. */
  let leftInsertOn: KeyboardEvent | null = null;

  /** For the e2e harness; called after every key and message. */
  const markMode = (): void => {
    document.documentElement?.setAttribute("data-vl-mode", isHinting() ? "hints" : isFindOpen() ? "find" : mode);
  };

  const consume = (event: KeyboardEvent): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
    swallowed.add(event.code);
  };

  const resetPending = (): void => {
    if (!matcher.isPending && !borrowed) return;
    matcher.reset();
    borrowed = false;
    hud("");
  };

  /** Closes everything that is open on the page. */
  const closeAll = (): void => {
    stopHints();
    clearFind();
    closeFind();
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

  const ACTIONS: Record<Command, (event: KeyboardEvent) => void> = {
    scrollDown: (e) => scrollLine("y", 1, e.code),
    scrollUp: (e) => scrollLine("y", -1, e.code),
    scrollLeft: (e) => scrollLine("x", -1, e.code),
    scrollRight: (e) => scrollLine("x", 1, e.code),
    scrollHalfDown: (e) => scrollHalfPage(1, e.code),
    scrollHalfUp: (e) => scrollHalfPage(-1, e.code),
    scrollTop: () => scrollToEdge("top"),
    scrollBottom: () => scrollToEdge("bottom"),
    hintOpen: () => startHints("open"),
    hintOpenNewTab: () => startHints("newTab"),
    hintYank: () => startHints("yank"),
    focusInput: focusFirstInput,
    find: startFind,
    findNext: () => findNext(true),
    findPrev: () => findNext(false),
    yankUrl: () => copy(location.href, "Copied page URL"),
    historyBack: () => history.back(),
    historyForward: () => history.forward(),
    reload: () => location.reload(),
    tabNext: () => void request({ kind: "tab", op: "next" }),
    tabPrev: () => void request({ kind: "tab", op: "prev" }),
    tabClose: () => void request({ kind: "tab", op: "close" }),
    tabRestore: () => void request({ kind: "tab", op: "restore" }),
    tabNew: () => void request({ kind: "tab", op: "new" }),
    omnibar: () => void request({ kind: "omnibar", mode: "all" }),
    omnibarNewTab: () => void request({ kind: "omnibar", mode: "allNewTab" }),
    omnibarTabs: () => void request({ kind: "omnibar", mode: "tabs" }),
    omnibarBookmarks: () => void request({ kind: "omnibar", mode: "bookmarks" }),
    help: () => void request({ kind: "omnibar", mode: "help" }),
    insertMode: () => {
      mode = "insert";
      hud("-- INSERT --  Esc to leave");
    },
  };

  /** Consumes the key if it is part of a command, and runs the command it completes. */
  const act = (event: KeyboardEvent, name: string): void => {
    const inHud = matcher.isPending || borrowed;
    const match = matcher.feed(name);
    if (match.kind === "pending") {
      consume(event);
      return hud(match.keys);
    }
    borrowed = false;
    if (inHud) hud("");
    if (match.kind === "none") return;
    consume(event);
    ACTIONS[match.command](event);
  };

  /** On page-first sites, runs after the page's own listeners, unless one of them stopped the event. */
  const afterPage = (event: KeyboardEvent): void => {
    if (!event.isTrusted) return;
    const name = keyName(event);
    const active = deepActiveElement();
    if (event.defaultPrevented || name === null || (active && ownsKeys(active))) return resetPending();
    act(event, name);
    swallowed.delete(event.code); // the page saw the key go down, so it has to see it come up
    if (__TEST__) markMode();
  };

  const handleKeydown = (event: KeyboardEvent): void => {
    if (!event.isTrusted) return;
    window.removeEventListener("keydown", afterPage); // still there if the page stopped the last key
    if (!chrome.runtime?.id) return teardown(); // orphaned by an extension reload
    if (!event.repeat) releaseScroll(); // macOS sends no keyup for a key let go while Command is down
    if (isHinting()) {
      if (hintKey(event)) consume(event);
      return;
    }
    if (isFindOpen()) {
      if (isOverlayTarget(event.target)) {
        if (findKey(event)) consume(event);
        else event.stopImmediatePropagation(); // typing: hidden from the page, still edits the bar
        return;
      }
      // Focus left the find bar (a click into the page): close it, then treat the key normally.
      closeFind();
    }
    if (mode === "paused") return;
    if (mode === "insert") {
      if (event.key === "Escape") {
        leftInsertOn = event;
        mode = "normal";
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
        clearFind();
      }
      return;
    }
    if (pageKeys === null || borrowed) return act(event, name);
    if (pageKeys.includes(name)) return resetPending();
    window.addEventListener("keydown", afterPage); // added anew for each key, so that it comes last
  };

  const onKeydown = (event: KeyboardEvent): void => {
    handleKeydown(event);
    if (__TEST__) markMode();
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
    releaseScroll(event.code);
    if (!swallowed.delete(event.code)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const isolate = (event: Event): void => {
    if (!isOverlayTarget(event.target)) return;
    event.stopImmediatePropagation();
    if (event.type === "input") onFindInput();
  };

  const onWindowBlur = (event: Event): void => {
    if (event.target !== window) return;
    releaseScroll();
    swallowed.clear();
  };

  const togglePause = (): void => {
    closeAll();
    resetPending();
    const paused = mode !== "paused";
    mode = paused ? "paused" : "normal";
    hud(paused ? "Paused: keys go to the page" : "Resumed", 1500);
    void request({ kind: "paused", paused });
  };

  /** Pulls focus out of iframes and fields so keys reach normal mode again. */
  const focusPage = (): void => {
    const deep = deepActiveElement();
    if (deep instanceof HTMLElement && deep !== document.body) deep.blur();
    const top = document.activeElement;
    if (top instanceof HTMLElement && top !== document.body) top.blur();
    window.focus();
    if (mode === "insert") mode = "normal";
    if (pageKeys === null || mode === "paused") return hud("Keys: vimiumlike", 1000);
    borrowed = true;
    hud("Next command: vimiumlike");
  };

  const onMessage = (message: unknown, sender: chrome.runtime.MessageSender): undefined => {
    if (sender.id !== chrome.runtime.id || sender.tab) return; // only our service worker
    const parsed = parseBackgroundMessage(message);
    if (parsed?.kind === "togglePause") togglePause();
    else if (parsed?.kind === "focusPage") focusPage();
    if (__TEST__) markMode();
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
    window.removeEventListener("keydown", afterPage);
    chrome.runtime?.onMessage.removeListener(onMessage);
    closeAll();
    releaseScroll();
    removeOverlay();
    if (globalThis.__vimiumlike === installed) globalThis.__vimiumlike = undefined;
  };

  const installed: Installed = {
    buildId: __BUILD_ID__,
    alive: () => !torn && chrome.runtime?.id !== undefined,
    teardown,
  };
  globalThis.__vimiumlike = installed;

  for (const [type, fn, capture] of listeners) window.addEventListener(type, fn as EventListener, capture);
  chrome.runtime.onMessage.addListener(onMessage);
  if (__TEST__) {
    if (document.documentElement) markMode();
    else document.addEventListener("readystatechange", markMode, { once: true });
  }
}

install();
