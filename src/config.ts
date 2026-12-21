import type { Command } from "./shared/commands";

/**
 * How a site is treated. "off": nothing runs there. Otherwise the site's own shortcuts come first: a key acts
 * only if the page leaves it alone, which it shows by not canceling the event. `pageKeys` always go to the
 * page: those it acts on without canceling them, or may. The focus-page shortcut (Alt+Shift+K) gives the
 * next command to vimiumlike all the same.
 */
export type Site = "off" | { pageKeys: string };

export interface Config {
  /** Characters used for link-hint labels, most comfortable first. */
  hintChars: string;
  /** Pixels per `j`/`k` tap. */
  scrollStep: number;
  /** By Chrome match pattern. */
  sites: Record<string, Site>;
  /** Commands by the keys typed for them. */
  keymap: Record<string, Command>;
}

/**
 * The defaults. There is no runtime settings store: the build puts settings over these (scripts/settings.ts)
 * and compiles the result into every bundle in place of this module.
 */
export const config: Config = {
  hintChars: "sadfjklewcmpgh",
  scrollStep: 60,
  sites: {
    "https://accounts.google.com/*": "off",
    "https://account.proton.me/*": "off",
    "https://app.hey.com/*": { pageKeys: "x" }, // selects a thread; here it would close the tab
    "https://muse.ai/*": { pageKeys: "" },
    "https://read.readwise.io/*": { pageKeys: "bdfghlnortuyGHJLNOTX" },
  },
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
  },
};
