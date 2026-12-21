// Service worker. Holds no state: every handler works from the message and the sender.
import {
  isOpenableUrl,
  parseContentRequest,
  type BackgroundMessage,
  type ContentRequest,
  type Reply,
  type ResultOf,
} from "../shared/messages";
import { matchPatternRegExp } from "../shared/match";
import { activateInFrame, scanFrames } from "./frames";

/** The browser applies these to the static content script only; scripts injected from here must check them. */
const EXCLUDED = (chrome.runtime.getManifest().content_scripts ?? []).flatMap((script) => script.exclude_matches ?? []).map(matchPatternRegExp);
const isExcluded = (url: string): boolean => EXCLUDED.some((re) => re.test(url));

/** Resolves to the reply's value; throws with a message for the HUD. */
async function handle(request: ContentRequest, tab: chrome.tabs.Tab & { id: number }): Promise<ResultOf<ContentRequest>> {
  switch (request.kind) {
    case "tab":
      switch (request.op) {
        case "next":
        case "prev": {
          const tabs = await chrome.tabs.query({ windowId: tab.windowId });
          const i = tabs.findIndex((t) => t.id === tab.id);
          const next = tabs[(i + (request.op === "next" ? 1 : -1) + tabs.length) % tabs.length];
          if (next?.id !== undefined) await chrome.tabs.update(next.id, { active: true });
          return;
        }
        case "close":
          return chrome.tabs.remove(tab.id);
        case "restore":
          if (!(await chrome.permissions.contains({ permissions: ["sessions"] })))
            throw new Error("Restoring tabs needs the sessions permission: grant it from the toolbar popup");
          await chrome.sessions.restore();
          return;
        case "new":
          await chrome.tabs.create({ windowId: tab.windowId });
          return;
      }
    // The inner switch is exhaustive and every branch returns.
    case "openUrl":
      if (!isOpenableUrl(request.url)) throw new Error("Only http(s) links open in a new tab");
      await chrome.tabs.create({ url: request.url, active: false, index: tab.index + 1, openerTabId: tab.id });
      return;
    case "omnibar":
      // The popup reads its mode from the URL and resets this per-tab override on load.
      await chrome.action.setPopup({ tabId: tab.id, popup: `popup.html?mode=${request.mode}` });
      try {
        await chrome.action.openPopup({ windowId: tab.windowId });
      } catch (err) {
        await chrome.action.setPopup({ tabId: tab.id, popup: "popup.html" });
        throw err;
      }
      return;
    case "findStyles":
      return chrome.scripting.insertCSS({ target: { tabId: tab.id, frameIds: [0] }, files: ["find.css"] });
    case "scanFrames":
      return scanFrames(tab.id, request.embeds, isExcluded);
    case "activateInFrame":
      return activateInFrame(tab.id, request.frameId, request.index, request.mode);
    case "paused":
      return chrome.action.setBadgeText({ tabId: tab.id, text: request.paused ? "II" : "" });
  }
}

/** scripts/install.sh replaces the files of a running extension: loads the new ones, if there are any. */
async function loadNewBuild(): Promise<void> {
  const response = await fetch(chrome.runtime.getURL("manifest.json"));
  const onDisk: chrome.runtime.Manifest = await response.json();
  if (onDisk.version !== chrome.runtime.getManifest().version) chrome.runtime.reload();
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const request = parseContentRequest(message);
  const tab = sender.tab;
  // Only our own top-frame content scripts may ask for anything.
  if (!request || sender.id !== chrome.runtime.id || tab?.id === undefined || sender.frameId !== 0) return false;
  setTimeout(loadNewBuild, 1000); // by then this request is done
  handle(request, { ...tab, id: tab.id }).then(
    (value) => sendResponse({ ok: true, value } satisfies Reply<unknown>),
    (err: unknown) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) } satisfies Reply<unknown>),
  );
  return true;
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (tab?.id === undefined) return;
  const message: BackgroundMessage | null =
    command === "toggle-pause" ? { kind: "togglePause" } : command === "focus-page" ? { kind: "focusPage" } : null;
  if (!message) return;
  // No receiver means there is no content script here (excluded site or browser page); there is nothing to toggle.
  chrome.tabs.sendMessage(tab.id, message, { frameId: 0 }).catch((err: unknown) => console.debug(command, err));
});

// Static content scripts only reach pages loaded after install. Inject into existing tabs now; the
// new content script tears down one from a previous build.
chrome.runtime.onInstalled.addListener(async () => {
  const injections: Promise<unknown>[] = [];
  for (const { id, url, discarded } of await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] })) {
    if (id === undefined || url === undefined || discarded || isExcluded(url)) continue;
    injections.push(
      chrome.scripting
        .executeScript({ target: { tabId: id, frameIds: [0] }, files: ["content.js"] })
        .catch((err: unknown) => console.debug("content script injection skipped", url, err)),
    );
  }
  await Promise.all(injections);
});
