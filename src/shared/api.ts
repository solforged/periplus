import type { ContentRequest, Reply } from "./messages";

/**
 * The stub (always loaded, top frame) and the engine (injected on demand into the same isolated
 * world) talk through these globals. The page cannot see isolated-world globals.
 */

/** A keystroke reduced to what modes need; replayable after the engine finishes loading. */
export interface Key {
  /** KeyboardEvent.key */
  key: string;
  /** True when Ctrl, Alt, or Meta is held. */
  modified: boolean;
}

export type HintMode = "open" | "newTab" | "yank";

export interface StubApi {
  /** Build that installed this stub; a stub from another build is torn down and replaced. */
  buildId: string;
  /** False once torn down or orphaned by an extension reload. */
  alive(): boolean;
  teardown(): void;
  /** The overlay's shadow root, shown in the top layer above everything else on the page. */
  overlay(): ShadowRoot;
  /** Hides the overlay if nothing in it is visible. */
  releaseOverlay(): void;
  hud(text: string, ms?: number): void;
  /** Writes `text` to the clipboard and reports `done` (or the failure) in the HUD. */
  copy(text: string, done: string): void;
  send(request: ContentRequest): Promise<Reply>;
  /** Called by the engine when its mode ends, so keys route back to normal mode. */
  engineDone(): void;
}

export interface EngineApi {
  buildId: string;
  startHints(mode: HintMode): void;
  /** Opens the find bar with `initial` as the query (keys typed while the engine loaded). */
  startFind(initial: string): void;
  /** The find bar's text changed. */
  onFindInput(): void;
  /** Moves to the next or previous match of the last query, searching again if needed. */
  findNext(forward: boolean): void;
  /** Closes the find bar if open, keeping highlights. */
  closeFind(): void;
  /** Removes find highlights. */
  clearFind(): void;
  /**
   * Handles a key while hints are shown or the find bar has focus. True means the stub should
   * prevent the default action (hints: consume entirely); false lets it through.
   */
  onKey(key: Key): boolean;
  /** Ends any engine mode and removes find highlights. */
  stop(): void;
}

declare global {
  var __vimiumlike_stub: StubApi | undefined;
  var __vimiumlike_engine: EngineApi | undefined;
  /** True in `--test` builds: open shadow roots and data-vl-* attributes for the e2e harness. */
  const __TEST__: boolean;
  /** Unique per build, so a reloaded extension can replace orphaned content scripts. */
  const __BUILD_ID__: string;
}
