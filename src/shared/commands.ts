/** Every command a key sequence can map to, with the help text shown by `?`. */
export const COMMANDS = {
  scrollDown: "Scroll down",
  scrollUp: "Scroll up",
  scrollLeft: "Scroll left",
  scrollRight: "Scroll right",
  scrollHalfDown: "Scroll half a page down",
  scrollHalfUp: "Scroll half a page up",
  scrollTop: "Scroll to the top",
  scrollBottom: "Scroll to the bottom",
  hintOpen: "Open a link or click an element",
  hintOpenNewTab: "Open a link in a background tab",
  hintYank: "Copy a link's URL",
  focusInput: "Focus the first text field",
  find: "Find in page",
  findNext: "Next match",
  findPrev: "Previous match",
  yankUrl: "Copy the page URL",
  historyBack: "Go back",
  historyForward: "Go forward",
  reload: "Reload the page",
  tabNext: "Next tab",
  tabPrev: "Previous tab",
  tabClose: "Close tab",
  tabRestore: "Restore closed tab",
  tabNew: "New tab",
  omnibar: "Open URL, bookmark, or history entry",
  omnibarNewTab: "Open URL, bookmark, or history entry in a new tab",
  omnibarTabs: "Switch tabs",
  omnibarBookmarks: "Open a bookmark",
  help: "Show key bindings",
  insertMode: "Pass keys to the page until Escape",
} as const;

export type Command = keyof typeof COMMANDS;

/** Omnibar popup modes, passed to popup.html as `?mode=`. */
export type OmnibarMode = "all" | "allNewTab" | "tabs" | "bookmarks" | "help";

export const OMNIBAR_MODES: readonly OmnibarMode[] = ["all", "allNewTab", "tabs", "bookmarks", "help"];

export function isOmnibarMode(value: string | null): value is OmnibarMode {
  return value !== null && (OMNIBAR_MODES as readonly string[]).includes(value);
}
