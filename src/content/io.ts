// The service worker and the clipboard. Failures show in the HUD.
import { isOpenableUrl, type ContentRequest, type Effect, type Reply, type ResultOf } from "../shared/messages";
import { hud } from "./overlay";

/** Sends `req` to the service worker. */
export async function request<Request extends ContentRequest>(req: Request): Promise<Reply<ResultOf<Request>>> {
  let reply: Reply<ResultOf<Request>> | undefined;
  try {
    reply = await chrome.runtime.sendMessage(req);
  } catch (err) {
    reply = { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  reply ??= { ok: false, error: "No reply" };
  if (!reply.ok) hud(reply.error, 3000);
  return reply;
}

/** Writes `text` to the clipboard and reports `done` in the HUD. */
export function copy(text: string, done: string): void {
  if (!window.isSecureContext) return hud("Copying needs an https page", 3000);
  navigator.clipboard.writeText(text).then(
    () => hud(done, 1500),
    (err: unknown) => hud(`Copy failed: ${err instanceof Error ? err.message : String(err)}`, 3000),
  );
}

/** Does what activating a target left to the top frame. */
export function perform(effect: Effect | null): void {
  switch (effect?.kind) {
    case "copy":
      return copy(effect.text, effect.done);
    case "open":
      void request({ kind: "openUrl", url: effect.url });
      return;
    case "navigate":
      // The URL can come from an iframe of another site: a javascript: URL would run in this page.
      if (isOpenableUrl(effect.url)) location.assign(effect.url);
      return;
    case "notice":
      return hud(effect.text, 3000);
  }
}
