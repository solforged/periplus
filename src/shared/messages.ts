import { isOmnibarMode, type OmnibarMode } from "./commands";

export type TabOp = "next" | "prev" | "close" | "restore" | "new";

const TAB_OPS: readonly TabOp[] = ["next", "prev", "close", "restore", "new"];

/** Requests a top-frame content script may send to the service worker. */
export type ContentRequest =
  | { kind: "tab"; op: TabOp }
  | { kind: "openUrl"; url: string }
  | { kind: "omnibar"; mode: OmnibarMode }
  | { kind: "findStyles" }
  | { kind: "paused"; paused: boolean };

/** Messages the service worker sends to a tab's top-frame content script. */
export type BackgroundMessage = { kind: "togglePause" } | { kind: "focusPage" };

export type Reply = { ok: true } | { ok: false; error: string };

/** Parses an untrusted runtime message into a ContentRequest, or null if it is not one. */
export function parseContentRequest(value: unknown): ContentRequest | null {
  if (typeof value !== "object" || value === null) return null;
  const m = value as Record<string, unknown>;
  switch (m.kind) {
    case "tab":
      return typeof m.op === "string" && (TAB_OPS as readonly string[]).includes(m.op)
        ? { kind: "tab", op: m.op as TabOp }
        : null;
    case "openUrl":
      return typeof m.url === "string" ? { kind: "openUrl", url: m.url } : null;
    case "omnibar":
      return typeof m.mode === "string" && isOmnibarMode(m.mode) ? { kind: "omnibar", mode: m.mode } : null;
    case "findStyles":
      return { kind: "findStyles" };
    case "paused":
      return typeof m.paused === "boolean" ? { kind: "paused", paused: m.paused } : null;
    default:
      return null;
  }
}

export function parseBackgroundMessage(value: unknown): BackgroundMessage | null {
  if (typeof value !== "object" || value === null) return null;
  const kind = (value as Record<string, unknown>).kind;
  return kind === "togglePause" || kind === "focusPage" ? { kind } : null;
}

/** Only http(s) URLs may be opened on a content script's behalf. */
export function isOpenableUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
