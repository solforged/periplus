// The service worker and the clipboard. Failures show in the HUD.
import type { ContentRequest, Reply } from "../shared/messages";
import { hud } from "./overlay";

/** Sends `req` to the service worker; resolves to whether it succeeded. */
export async function request(req: ContentRequest): Promise<boolean> {
  let reply: Reply | undefined;
  try {
    reply = await chrome.runtime.sendMessage(req);
  } catch (err) {
    reply = { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  if (reply?.ok) return true;
  hud(reply?.error ?? "No reply", 3000);
  return false;
}

/** Writes `text` to the clipboard and reports `done` in the HUD. */
export function copy(text: string, done: string): void {
  if (!window.isSecureContext) return hud("Copying needs an https page", 3000);
  navigator.clipboard.writeText(text).then(
    () => hud(done, 1500),
    (err: unknown) => hud(`Copy failed: ${err instanceof Error ? err.message : String(err)}`, 3000),
  );
}
