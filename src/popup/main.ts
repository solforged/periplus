import { config } from "../config";
import { COMMANDS, isOmnibarMode, type Command, type OmnibarMode } from "../shared/commands";

type Kind = "tab" | "bookmark" | "history" | "open" | "search" | "help";

interface Item {
  kind: Kind;
  title: string;
  url: string;
  /** Text of the small tag on the right. */
  tag: string;
  score: number;
  tabId?: number;
  windowId?: number;
}

type OptionalPermission = "history" | "bookmarks" | "sessions";

const MAX_ROWS = 15;
const OPTIONAL: OptionalPermission[] = ["history", "bookmarks", "sessions"];

const param = new URLSearchParams(location.search).get("mode");
const mode: OmnibarMode = isOmnibarMode(param) ? param : "all";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = $<HTMLInputElement>("q");
const list = $<HTMLUListElement>("list");
const notice = $<HTMLDivElement>("notice");
const noticeText = $<HTMLSpanElement>("notice-text");
const grantButton = $<HTMLButtonElement>("grant");

let seq = 0;
let items: Item[] = [];
let rows: HTMLLIElement[] = [];
let selected = -1;
let granted = new Set<OptionalPermission>();
let missing: OptionalPermission[] = [];
let helpItems: Item[] = [];

// ---------- helpers ----------

function isWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** Returns the URL to open if the input looks like one, else null. */
function urlFromInput(q: string): string | null {
  let url: string;
  if (/^https?:\/\/\S+$/i.test(q)) url = q;
  else if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?([/?#]\S*)?$/i.test(q)) url = `http://${q}`;
  else if (/^([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?([/?#]\S*)?$/i.test(q)) url = `https://${q}`;
  else return null;
  return isWebUrl(url) ? url : null;
}

/** 0 = absent, 1 = substring, 2 = starts a word. */
function find(text: string, token: string): number {
  let best = 0;
  for (let i = text.indexOf(token); i >= 0; i = text.indexOf(token, i + 1)) {
    if (i === 0 || !/[\p{L}\p{N}]/u.test(text.charAt(i - 1))) return 2;
    best = 1;
  }
  return best;
}

/** Null unless every token occurs in the title or URL. */
function matchScore(title: string, url: string, tokens: string[]): number | null {
  const t = title.toLowerCase();
  const u = url.toLowerCase();
  let total = 0;
  for (const token of tokens) {
    const inTitle = find(t, token);
    const inUrl = find(u, token);
    if (!inTitle && !inUrl) return null;
    total += Math.max(inTitle * 10, inUrl * 2);
  }
  return total;
}

function highlight(parent: HTMLElement, text: string, tokens: string[]): void {
  const lower = text.toLowerCase();
  const marked = new Uint8Array(text.length);
  for (const token of tokens) {
    for (let i = lower.indexOf(token); i >= 0; i = lower.indexOf(token, i + token.length)) {
      marked.fill(1, i, i + token.length);
    }
  }
  let start = 0;
  while (start < text.length) {
    let end = start + 1;
    while (end < text.length && marked[end] === marked[start]) end++;
    const piece = text.slice(start, end);
    if (marked[start]) {
      const mark = document.createElement("mark");
      mark.textContent = piece;
      parent.append(mark);
    } else {
      parent.append(piece);
    }
    start = end;
  }
}

// ---------- sources ----------

const KIND_BONUS: Record<string, number> = { tab: 15, bookmark: 8, history: 0 };

function scored(kind: Kind, title: string, url: string, tokens: string[], extra = 0): number | null {
  const base = matchScore(title, url, tokens);
  return base === null ? null : base + (KIND_BONUS[kind] ?? 0) + extra;
}

async function tabItems(tokens: string[]): Promise<Item[]> {
  const tabs = await chrome.tabs.query({});
  tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  const out: Item[] = [];
  for (const tab of tabs) {
    if (tab.id === undefined || !tab.url) continue;
    const title = tab.title || tab.url;
    const score = scored("tab", title, tab.url, tokens);
    if (score !== null) out.push({ kind: "tab", title, url: tab.url, tag: "tab", score, tabId: tab.id, windowId: tab.windowId });
  }
  return out;
}

async function bookmarkItems(query: string, tokens: string[]): Promise<Item[]> {
  const nodes = query ? await chrome.bookmarks.search(query) : await chrome.bookmarks.getRecent(MAX_ROWS);
  const out: Item[] = [];
  for (const node of nodes) {
    // Bookmarks may be javascript:/data: URLs; never offer those.
    if (!node.url || !isWebUrl(node.url)) continue;
    const title = node.title || node.url;
    const score = scored("bookmark", title, node.url, tokens);
    if (score !== null) out.push({ kind: "bookmark", title, url: node.url, tag: "bookmark", score });
  }
  return out;
}

async function historyItems(query: string, tokens: string[]): Promise<Item[]> {
  const entries = await chrome.history.search({ text: query, maxResults: 50, startTime: 0 });
  const now = Date.now();
  const out: Item[] = [];
  for (const entry of entries) {
    if (!entry.url || !isWebUrl(entry.url)) continue;
    const title = entry.title || entry.url;
    const days = Math.max(0, now - (entry.lastVisitTime ?? 0)) / 86_400_000;
    const extra = Math.min(5, Math.log2(1 + (entry.visitCount ?? 0))) + 3 / (1 + days / 7);
    const score = scored("history", title, entry.url, tokens, extra);
    if (score !== null) out.push({ kind: "history", title, url: entry.url, tag: "history", score });
  }
  return out;
}

async function gather(query: string, tokens: string[]): Promise<Item[]> {
  const quiet = <T>(p: Promise<T[]>) => p.catch(() => [] as T[]);
  const wantTabs = mode !== "bookmarks";
  const wantBookmarks = mode === "bookmarks" || (mode !== "tabs" && query !== "");
  const wantHistory = (mode === "all" || mode === "allNewTab") && query !== "";
  const [tabs, bookmarks, history] = await Promise.all([
    wantTabs ? quiet(tabItems(tokens)) : [],
    wantBookmarks && granted.has("bookmarks") ? quiet(bookmarkItems(query, tokens)) : [],
    wantHistory && granted.has("history") ? quiet(historyItems(query, tokens)) : [],
  ]);
  // Tabs first so that a URL open in a tab is shown as the tab, not as bookmark/history.
  const seen = new Set<string>();
  const merged: Item[] = [];
  for (const item of [...tabs, ...bookmarks, ...history]) {
    if (item.kind !== "tab" && seen.has(item.url)) continue;
    seen.add(item.url);
    merged.push(item);
  }
  if (query) merged.sort((a, b) => b.score - a.score);
  return merged.slice(0, MAX_ROWS);
}

async function loadHelp(): Promise<void> {
  const keysByCommand = new Map<Command, string[]>();
  for (const [keys, command] of Object.entries(config.keymap) as [string, Command][]) {
    keysByCommand.set(command, [...(keysByCommand.get(command) ?? []), keys]);
  }
  // COMMANDS is declared in a sensible order (scrolling, hints, history, tabs, omnibar).
  for (const command of Object.keys(COMMANDS) as Command[]) {
    const keys = keysByCommand.get(command);
    if (keys) helpItems.push({ kind: "help", title: COMMANDS[command], url: "", tag: keys.join("  "), score: 0 });
  }
  const shortcuts = await chrome.commands.getAll().catch(() => []);
  for (const shortcut of shortcuts) {
    const title = shortcut.description || shortcut.name || "";
    helpItems.push({ kind: "help", title, url: "Browser shortcut", tag: shortcut.shortcut || "not set", score: 0 });
  }
}

// ---------- rendering ----------

function setSelected(index: number): void {
  rows[selected]?.setAttribute("aria-selected", "false");
  selected = rows.length ? (index + rows.length) % rows.length : -1;
  const row = rows[selected];
  if (!row) return;
  row.setAttribute("aria-selected", "true");
  input.setAttribute("aria-activedescendant", row.id);
  row.scrollIntoView({ block: "nearest" });
}

function buildRow(item: Item, index: number, tokens: string[]): HTMLLIElement {
  const row = document.createElement("li");
  row.className = "row";
  row.id = `row-${index}`;
  row.setAttribute("role", "option");
  row.setAttribute("aria-selected", "false");
  const main = document.createElement("div");
  main.className = "main";
  const title = document.createElement("div");
  title.className = "title";
  const url = document.createElement("div");
  url.className = "url";
  if (item.kind === "open" || item.kind === "search") title.textContent = item.title;
  else highlight(title, item.title, tokens);
  if (item.kind === "tab" || item.kind === "bookmark" || item.kind === "history") highlight(url, item.url, tokens);
  else url.textContent = item.url;
  main.append(title, url);
  const tag = document.createElement("span");
  tag.className = item.kind === "help" ? "tag keys" : "tag";
  tag.textContent = item.tag;
  row.append(main, tag);
  // Keep focus in the input when clicking.
  row.addEventListener("mousedown", (e) => e.preventDefault());
  row.addEventListener("click", (e) => void activate(item, e.shiftKey));
  return row;
}

function render(next: Item[], tokens: string[], preferred: number): void {
  items = next;
  rows = next.map((item, i) => buildRow(item, i, tokens));
  list.replaceChildren(...rows);
  selected = -1;
  setSelected(preferred);
}

async function refresh(): Promise<void> {
  const mine = ++seq;
  const query = input.value.trim();
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (mode === "help") {
    const shown = helpItems.filter((it) => matchScore(`${it.title} ${it.tag}`, it.url, tokens) !== null);
    render(shown, tokens, 0);
    return;
  }
  const found = await gather(query, tokens);
  if (mine !== seq) return; // a newer keystroke superseded this response
  const prefix: Item[] = [];
  let preferred = 0;
  if ((mode === "all" || mode === "allNewTab") && query) {
    const url = urlFromInput(query);
    if (url) prefix.push({ kind: "open", title: `Open ${url}`, url: "", tag: "open", score: 0 });
    else {
      prefix.push({ kind: "search", title: `Search ${query}`, url: "", tag: "search", score: 0 });
      // Searching is always one arrow-up away, but an existing match is the better default.
      if (found.length) preferred = 1;
    }
  }
  render([...prefix, ...found], tokens, preferred);
}

// ---------- actions ----------

function showError(text: string): void {
  noticeText.textContent = text;
  grantButton.hidden = true;
  notice.hidden = false;
}

async function activate(item: Item | undefined, flip: boolean): Promise<void> {
  if (!item || item.kind === "help") return;
  const newTab = (mode === "allNewTab") !== flip;
  try {
    if (item.kind === "tab" && item.tabId !== undefined && item.windowId !== undefined) {
      await chrome.tabs.update(item.tabId, { active: true });
      await chrome.windows.update(item.windowId, { focused: true });
    } else if (item.kind === "search") {
      await chrome.search.query({ text: input.value.trim(), disposition: newTab ? "NEW_TAB" : "CURRENT_TAB" });
    } else {
      const url = item.kind === "open" ? urlFromInput(input.value.trim()) : item.url;
      if (!url || !isWebUrl(url)) return;
      if (newTab) await chrome.tabs.create({ url });
      else {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id === undefined) await chrome.tabs.create({ url });
        else await chrome.tabs.update(tab.id, { url });
      }
    }
    window.close();
  } catch (error) {
    showError(error instanceof Error ? error.message : String(error));
  }
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.isComposing) return;
  const ctrl = e.ctrlKey && !e.metaKey && !e.altKey;
  let step = 0;
  if (e.key === "ArrowDown" || (ctrl && e.key === "n") || (e.key === "Tab" && !e.shiftKey)) step = 1;
  else if (e.key === "ArrowUp" || (ctrl && e.key === "p") || (e.key === "Tab" && e.shiftKey)) step = -1;
  if (step) {
    e.preventDefault();
    setSelected(selected + step);
  } else if (e.key === "Enter") {
    e.preventDefault();
    void activate(items[selected], e.shiftKey);
  } else if (e.key === "Escape") {
    e.preventDefault();
    window.close();
  }
}

// ---------- permissions ----------

async function loadPermissions(): Promise<void> {
  const flags = await Promise.all(OPTIONAL.map((p) => chrome.permissions.contains({ permissions: [p] }).catch(() => false)));
  granted = new Set(OPTIONAL.filter((_, i) => flags[i]));
  missing = OPTIONAL.filter((p) => !granted.has(p));
  if (missing.length && mode !== "help") {
    noticeText.textContent = `Not granted: ${missing.join(", ")}. Results from these are skipped.`;
    grantButton.hidden = false;
    notice.hidden = false;
  } else {
    notice.hidden = true;
  }
}

grantButton.addEventListener("click", () => {
  // Must be called synchronously from the click to count as a user gesture.
  chrome.permissions
    .request({ permissions: [...missing] })
    .then(loadPermissions)
    .then(refresh)
    .catch((error: unknown) => showError(error instanceof Error ? error.message : String(error)));
});

// ---------- startup ----------

function resetPopup(): void {
  // The service worker set popup.html?mode=... just before openPopup(); restore the plain popup.
  chrome.tabs
    .query({ active: true, currentWindow: true })
    .then(([tab]) => (tab?.id === undefined ? undefined : chrome.action.setPopup({ tabId: tab.id, popup: "popup.html" })))
    .catch(() => {});
}

const placeholders: Record<OmnibarMode, string> = {
  all: "Search tabs, bookmarks, history; or type a URL",
  allNewTab: "Open in a new tab: search tabs, bookmarks, history, or type a URL",
  tabs: "Switch to a tab",
  bookmarks: "Open a bookmark",
  help: "Filter key bindings",
};
input.placeholder = placeholders[mode];
input.addEventListener("input", () => void refresh());
document.addEventListener("keydown", onKeyDown);
resetPopup();
input.focus();
void (async () => {
  if (mode === "help") await loadHelp();
  await loadPermissions();
  await refresh();
})();
