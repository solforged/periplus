// Injected on demand into the top frame's isolated world by the service worker (`loadEngine`).
import type { EngineApi } from "../shared/api";
import { onKey, startHints, stop } from "./hints";

const engine: EngineApi = { buildId: __BUILD_ID__, startHints, onKey, stop };
globalThis.__vimiumlike_engine = engine;
