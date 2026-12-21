import { isOmnibarMode, type OmnibarMode } from "./commands";

export type TabOp = "next" | "prev" | "close" | "restore" | "new";

const TAB_OPS: readonly TabOp[] = ["next", "prev", "close", "restore", "new"];

/** What a hint does with its target. */
export type HintMode = "open" | "newTab" | "yank";

const HINT_MODES: readonly HintMode[] = ["open", "newTab", "yank"];

/** A visible iframe, as the document around it sees it. */
export interface Embed {
  /** Its position in that document's frame list (`window[index]`), by which the iframe can recognize itself. */
  index: number;
  /** Where its viewport starts in the viewport around it. */
  x: number;
  y: number;
  /** Size of its CSS pixels relative to those around it (1 unless transformed). */
  scale: number;
}

/** Something to hint inside an iframe, in the coordinates of the top frame's viewport. */
export interface FrameTarget {
  frameId: number;
  /** Position in the iframe's own list of targets. */
  index: number;
  left: number;
  top: number;
  /** A point on the target that a click would reach, as far as the iframe can tell. */
  point: [number, number];
}

/** What activating a target leaves to the top frame, which has the HUD, the clipboard, and the user's activation. */
export type Effect =
  | { kind: "copy"; text: string; done: string }
  | { kind: "open"; url: string }
  | { kind: "navigate"; url: string }
  | { kind: "notice"; text: string };

/** Requests a top-frame content script may send to the service worker. */
export type ContentRequest =
  | { kind: "tab"; op: TabOp }
  | { kind: "openUrl"; url: string }
  | { kind: "omnibar"; mode: OmnibarMode }
  | { kind: "findStyles" }
  | { kind: "scanFrames"; embeds: Embed[] }
  | { kind: "activateInFrame"; frameId: number; index: number; mode: HintMode }
  | { kind: "paused"; paused: boolean };

/** Messages the service worker sends to a tab's top-frame content script. */
export type BackgroundMessage = { kind: "togglePause" } | { kind: "focusPage" };

/** What the service worker answers, by request kind; the other requests get no value back. */
interface Results {
  scanFrames: FrameTarget[];
  activateInFrame: Effect | null;
}

export type ResultOf<Request extends ContentRequest> = Request extends { kind: keyof Results } ? Results[Request["kind"]] : void;

export type Reply<Value> = { ok: true; value: Value } | { ok: false; error: string };

function isEmbed(value: unknown): value is Embed {
  if (typeof value !== "object" || value === null) return false;
  const e = value as Record<string, unknown>;
  return [e.index, e.x, e.y, e.scale].every(Number.isFinite);
}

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
    case "scanFrames":
      return Array.isArray(m.embeds) && m.embeds.every(isEmbed) ? { kind: "scanFrames", embeds: m.embeds } : null;
    case "activateInFrame":
      return typeof m.frameId === "number" &&
        typeof m.index === "number" &&
        typeof m.mode === "string" &&
        (HINT_MODES as readonly string[]).includes(m.mode)
        ? { kind: "activateInFrame", frameId: m.frameId, index: m.index, mode: m.mode as HintMode }
        : null;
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
