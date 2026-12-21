// Injected on demand into the top frame's isolated world by the service worker (`loadEngine`).
import type { EngineApi } from "../shared/api";
import { clearFind, closeFind, findKey, findNext, isFindOpen, onFindInput, startFind } from "./find";
import { onKey as hintKey, startHints, stop as stopHints } from "./hints";

const engine: EngineApi = {
  buildId: __BUILD_ID__,
  startHints,
  startFind,
  onFindInput,
  findNext,
  closeFind,
  clearFind,
  onKey: (key) => (isFindOpen() ? findKey(key) : hintKey(key)),
  stop: () => {
    stopHints();
    clearFind();
    closeFind();
  },
};
globalThis.__vimiumlike_engine = engine;
