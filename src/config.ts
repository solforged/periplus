import type { Command } from "./shared/commands";

/**
 * Compiled into every bundle and the generated manifest. There is no runtime settings store:
 * change this file (later: a Nix-generated JSON) and rebuild.
 */
export const config = {
  /** Characters used for link-hint labels, most comfortable first. */
  hintChars: "sadfjklewcmpgh",
  /** Pixels per `j`/`k` tap. */
  scrollStep: 60,
  /** Sites where the content script is never injected (Chrome match patterns). */
  excludeMatches: [
    "https://accounts.google.com/*",
    "https://account.proton.me/*",
  ],
  /**
   * Sites whose own shortcuts come first: a key acts here only if the page leaves it alone, which it shows
   * by not canceling the event. `keys` always go to the page: those it acts on without canceling them, or
   * may. The focus-page shortcut (Alt+Shift+K) gives the next command to vimiumlike all the same.
   */
  pageFirst: [
    { match: "https://app.hey.com/*", keys: "x" }, // selects a thread; here it would close the tab
    { match: "https://muse.ai/*", keys: "" },
    { match: "https://read.readwise.io/*", keys: "bdfghlnortuyGHJLNOTX" },
  ],
  keymap: {
    j: "scrollDown",
    k: "scrollUp",
    h: "scrollLeft",
    l: "scrollRight",
    d: "scrollHalfDown",
    u: "scrollHalfUp",
    gg: "scrollTop",
    G: "scrollBottom",
    f: "hintOpen",
    F: "hintOpenNewTab",
    yf: "hintYank",
    gi: "focusInput",
    "/": "find",
    n: "findNext",
    N: "findPrev",
    yy: "yankUrl",
    H: "historyBack",
    L: "historyForward",
    r: "reload",
    J: "tabPrev",
    K: "tabNext",
    gT: "tabPrev",
    gt: "tabNext",
    x: "tabClose",
    X: "tabRestore",
    t: "tabNew",
    o: "omnibar",
    O: "omnibarNewTab",
    T: "omnibarTabs",
    b: "omnibarBookmarks",
    "?": "help",
    i: "insertMode",
  } satisfies Record<string, Command>,
} as const;
