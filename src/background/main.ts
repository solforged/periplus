// Service worker. Holds no state: every handler works from the message and the sender.
import { config } from "../config";
import { isOpenableUrl, parseContentRequest, type BackgroundMessage, type ContentRequest, type Reply } from "../shared/messages";
import { matchPatternRegExp } from "../shared/match";

const EXCLUDED = config.excludeMatches.map(matchPatternRegExp);

async function handle(request: ContentRequest, tab: chrome.tabs.Tab & { id: number }): Promise<Reply> {
  switch (request.kind) {
    case "tab":
      switch (request.op) {
        case "next":
        case "prev": {
          const tabs = await chrome.tabs.query({ windowId: tab.windowId });
          const i = tabs.findIndex((t) => t.id === tab.id);
          const next = tabs[(i + (request.op === "next" ? 1 : -1) + tabs.length) % tabs.length];
          if (next?.id !== undefined) await chrome.tabs.update(next.id, { active: true });
          return { ok: true };
        }
        case "close":
          await chrome.tabs.remove(tab.id);
          return { ok: true };
        case "restore":
          if (!(await chrome.permissions.contains({ permissions: ["sessions"] })))
            return { ok: false, error: "Restoring tabs needs the sessions permission: grant it from the toolbar popup" };
          await chrome.sessions.restore();
          return { ok: true };
        case "new":
          await chrome.tabs.create({ windowId: tab.windowId });
          return { ok: true };
      }
    // The inner switch is exhaustive and every branch returns.
    case "openUrl":
      if (!isOpenableUrl(request.url)) return { ok: false, error: "Only http(s) links open in a new tab" };
      await chrome.tabs.create({ url: request.url, active: false, index: tab.index + 1, openerTabId: tab.id });
      return { ok: true };
    case "omnibar":
      // The popup reads its mode from the URL and resets this per-tab override on load.
      await chrome.action.setPopup({ tabId: tab.id, popup: `popup.html?mode=${request.mode}` });
      try {
        await chrome.action.openPopup({ windowId: tab.windowId });
      } catch (err) {
        await chrome.action.setPopup({ tabId: tab.id, popup: "popup.html" });
        throw err;
      }
      return { ok: true };
    case "loadEngine": {
      const target = { tabId: tab.id, frameIds: [0] };
      await Promise.all([
        chrome.scripting.executeScript({ target, files: ["engine.js"] }),
        chrome.scripting.insertCSS({ target, files: ["engine.css"] }),
      ]);
      return { ok: true };
    }
    case "paused":
      await chrome.action.setBadgeText({ tabId: tab.id, text: request.paused ? "II" : "" });
      return { ok: true };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const request = parseContentRequest(message);
  const tab = sender.tab;
  // Only our own top-frame content scripts may ask for anything.
  if (!request || sender.id !== chrome.runtime.id || tab?.id === undefined || sender.frameId !== 0) return false;
  handle(request, { ...tab, id: tab.id }).then(sendResponse, (err: unknown) =>
    sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) } satisfies Reply),
  );
  return true;
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (tab?.id === undefined) return;
  const message: BackgroundMessage | null =
    command === "toggle-pause" ? { kind: "togglePause" } : command === "focus-page" ? { kind: "focusPage" } : null;
  if (!message) return;
  // No receiver means the stub is absent here (excluded site or browser page); there is nothing to toggle.
  chrome.tabs.sendMessage(tab.id, message, { frameId: 0 }).catch((err: unknown) => console.debug(command, err));
});

// Static content scripts only reach pages loaded after install. Hand existing tabs a stub now; a
// stub from the previous build tears itself down when the new one arrives.
chrome.runtime.onInstalled.addListener(async () => {
  const injections: Promise<unknown>[] = [];
  for (const { id, url, discarded } of await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] })) {
    if (id === undefined || url === undefined || discarded || EXCLUDED.some((re) => re.test(url))) continue;
    injections.push(
      chrome.scripting
        .executeScript({ target: { tabId: id, frameIds: [0] }, files: ["stub.js"] })
        .catch((err: unknown) => console.debug("stub injection skipped", url, err)),
    );
  }
  await Promise.all(injections);
});
