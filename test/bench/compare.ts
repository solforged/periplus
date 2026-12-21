// Comparison benchmark: vimiumlike (release build) vs Vimium, Surfingkeys and Vimium C (Chrome Web Store
// builds) vs no extension, all in the same Brave, headless, one extension per fresh-profile launch.
//   bun run bench:compare          (builds .cache/bench-build/ first)
// Env: BENCH_RUNS=15 measured runs per subject (split over two rounds), BENCH_ONLY=none,vimium to select
// subjects, BENCH_IDLE_MS=1000, BENCH_REFRESH=1 to re-download the store builds.
//
// Metrics (every run uses a fresh tab, viewport 1280x800):
//   1. Load cost: CDP Performance.getMetrics after `load` + idle, on the `heavy` and `frames` pages.
//   2. Hint latency on `heavy`: key `f` -> hints showing, cold (first `f` after load) and warm (second `f`).
//   3. Hint count on `heavy`, read from the marker DOM (including closed shadow roots, through CDP DOM).
// Hint timing method (identical for every subject):
//   start = `event.timeStamp` of the trusted `f` keydown. A listener installed with
//           Page.addScriptToEvaluateOnNewDocument sits first on window (capture), before any content script,
//           so extensions cannot hide the event from it. timeStamp is the browser-process creation time of
//           the event (CDP Input.dispatchKeyEvent stamps it with TimeTicks::Now()), on the page's clock.
//   end   = the `performance.now()` of the first microtask in which a per-subject predicate is true. The
//           predicate runs after every script that mutates the document or an open shadow root under
//           <html>, or that opens a popover (popovers in a closed shadow root cause no visible mutation).
// Error bound: start is at most the browser->renderer IPC + main-thread queueing early compared with the
// event reaching JS ("delivery gap", reported). End is the moment the script that showed the hints returns,
// before the style, layout, and paint that put them on screen. Polling from tasks is not an option: the
// next task may run only after that rendering, which added 12-17 ms to some samples and nothing to others.
import { mkdir } from "node:fs/promises";
import { cpus, loadavg } from "node:os";
import { join, resolve } from "node:path";
import type { BrowserContext, CDPSession, Page } from "playwright-core";
import { launchSession } from "../e2e/harness";
import { BENCH_PAGES, FRAME_COUNT } from "./pages";
import { SUBJECTS, type HintObservation, type MarkerSpec, type Prepared, type Subject } from "./subjects";

const RUNS = Number(process.env.BENCH_RUNS ?? 15);
const IDLE_MS = Number(process.env.BENCH_IDLE_MS ?? 1000);
const VIEWPORT = { width: 1280, height: 800 };
const OUT_DIR = resolve(import.meta.dir, "..", "..", ".cache", "bench");
const ONLY = process.env.BENCH_ONLY?.split(",").map((s) => s.trim());

// ---------- statistics ----------

function quantile(samples: number[], q: number): number {
  if (samples.length === 0) return NaN;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))] ?? NaN;
}
const median = (samples: number[]): number => quantile(samples, 0.5);
const p95 = (samples: number[]): number => quantile(samples, 0.95);

// ---------- load cost ----------

type PageName = "heavy" | "frames";
const PAGE_PATHS: Record<PageName, string> = { heavy: "/heavy.html", frames: "/frames.html" };

interface LoadSample {
  /** Milliseconds, from CDP Performance.getMetrics (seconds there). */
  ScriptDuration: number;
  TaskDuration: number;
  LayoutDuration: number;
  RecalcStyleDuration: number;
  V8CompileDuration: number;
  JSHeapUsedMB: number;
  Frames: number;
  Documents: number;
  Nodes: number;
}
type LoadMetric = "ScriptDuration" | "TaskDuration" | "LayoutDuration" | "JSHeapUsedMB";

async function loadOnce(ctx: BrowserContext, url: string): Promise<LoadSample> {
  const page = await ctx.newPage();
  try {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Performance.enable");
    await page.goto(url, { waitUntil: "load" });
    await Bun.sleep(IDLE_MS);
    const { metrics } = await cdp.send("Performance.getMetrics");
    const m: Record<string, number> = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
    const ms = (name: string) => (m[name] ?? NaN) * 1000;
    return {
      ScriptDuration: ms("ScriptDuration"),
      TaskDuration: ms("TaskDuration"),
      LayoutDuration: ms("LayoutDuration"),
      RecalcStyleDuration: ms("RecalcStyleDuration"),
      V8CompileDuration: ms("V8CompileDuration"),
      JSHeapUsedMB: (m.JSHeapUsedSize ?? NaN) / 1048576,
      Frames: m.Frames ?? NaN,
      Documents: m.Documents ?? NaN,
      Nodes: m.Nodes ?? NaN,
    };
  } finally {
    await page.close();
  }
}

// ---------- hint latency ----------

interface HbState {
  which: "cold" | "warm";
  armed: boolean;
  start: number | null;
  arrival: number | null;
  end: number | null;
  timedOut: boolean;
  preds: Record<"cold" | "warm", () => boolean>;
  /** Prepares to time the next `f`. */
  arm(which: "cold" | "warm"): void;
}
declare global {
  interface Window {
    __hb: HbState;
  }
}

/** Installed before any other script. Timestamps the trusted `f` keydown, then checks the predicate on every change. */
function timerScript(obs: HintObservation): string {
  return `(() => {
  const wrap = (fn) => () => { try { return fn() === true; } catch { return false; } };
  const t = (window.__hb = {
    which: "cold", armed: false, start: null, arrival: null, end: null, timedOut: false,
    preds: { cold: wrap(() => (${obs.cold})), warm: wrap(() => (${obs.warm ?? "false"})) },
    arm(which) {
      Object.assign(t, { which, armed: true, start: null, arrival: null, end: null, timedOut: false });
      watched = [];
      observer = new MutationObserver(check);
      watch(document);
    },
  });
  let observer = null;
  let watched = [];
  let timeout;
  const watch = (root) => {
    watched.push(root);
    observer.observe(root, { subtree: true, childList: true, attributes: true });
  };
  const stop = () => {
    observer.disconnect();
    observer = null;
    clearTimeout(timeout);
  };
  const check = () => {
    const now = performance.now();
    if (!observer || t.start === null) return;
    for (const { shadowRoot } of document.documentElement.children) {
      if (shadowRoot && !watched.includes(shadowRoot)) watch(shadowRoot);
    }
    if (!t.preds[t.which]()) return;
    t.end = now;
    stop();
  };
  window.addEventListener("beforetoggle", () => queueMicrotask(check), true);
  window.addEventListener("keydown", (e) => {
    if (!t.armed || !e.isTrusted || e.key !== "f") return;
    t.armed = false;
    t.start = e.timeStamp;
    t.arrival = performance.now();
    timeout = setTimeout(() => { t.timedOut = true; stop(); }, 8000);
  }, true);
})();`;
}

interface HintTiming {
  /** End minus start, ms; null if the predicate never became true (or was true before `f`). */
  ms: number | null;
  /** performance.now() when our listener ran minus the event's timeStamp: IPC + queueing, ms. */
  deliveryGapMs: number | null;
  /** start lies between the page clock read just before the key press and the listener running. */
  startInBounds: boolean;
  problem?: string;
}

async function timedF(page: Page, which: "cold" | "warm"): Promise<HintTiming> {
  const bad = (problem: string): HintTiming => ({ ms: null, deliveryGapMs: null, startInBounds: false, problem });
  if (await page.evaluate((w) => window.__hb.preds[w](), which)) return bad("predicate already true before f");
  const before = await page.evaluate((w) => {
    window.__hb.arm(w);
    return performance.now();
  }, which);
  await page.keyboard.press("f");
  const deadline = Date.now() + 12_000;
  for (;;) {
    const t = await page.evaluate(() => {
      const { start, arrival, end, timedOut } = window.__hb;
      return { start, arrival, end, timedOut };
    });
    if (t.timedOut || t.end !== null) {
      if (t.start === null || t.arrival === null) return bad("f keydown never reached the timing listener");
      if (t.end === null) return bad("predicate not true within 8 s");
      return {
        ms: t.end - t.start,
        deliveryGapMs: t.arrival - t.start,
        startInBounds: t.start >= before && t.start <= t.arrival,
      };
    }
    if (Date.now() > deadline) return bad("no result after 12 s");
    await Bun.sleep(25);
  }
}

async function waitPredicateFalse(page: Page, which: "cold" | "warm"): Promise<boolean> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (!(await page.evaluate((w) => window.__hb.preds[w](), which))) return true;
    await Bun.sleep(25);
  }
  return false;
}

// ---------- marker inspection (open or closed shadow roots, through CDP DOM) ----------

interface MarkerInfo {
  count: number;
  /** Markers with non-empty label text. */
  labelled: number;
  /** Markers whose box intersects the viewport. */
  inViewport: number;
  sampleLabels: string[];
}

async function inspectMarkers(cdp: CDPSession, spec: MarkerSpec): Promise<MarkerInfo | { error: string }> {
  try {
    const host = (await cdp.send("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(spec.host)})` })).result;
    if (!host.objectId) return { error: `host ${spec.host} not found` };
    let rootId = host.objectId;
    if (spec.shadow) {
      const { node } = await cdp.send("DOM.describeNode", { objectId: host.objectId, pierce: true, depth: 1 });
      const root = node.shadowRoots?.[0];
      if (!root) return { error: "host has no shadow root visible to DevTools" };
      const resolved = await cdp.send("DOM.resolveNode", { backendNodeId: root.backendNodeId });
      if (!resolved.object.objectId) return { error: "could not resolve the shadow root" };
      rootId = resolved.object.objectId;
    }
    const call = await cdp.send("Runtime.callFunctionOn", {
      objectId: rootId,
      returnByValue: true,
      arguments: [{ value: spec.selector }],
      functionDeclaration: `function (selector) {
        const els = [...this.querySelectorAll(selector)];
        const inView = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight; };
        return {
          count: els.length,
          labelled: els.filter((e) => (e.textContent || "").trim() !== "").length,
          inViewport: els.filter(inView).length,
          sampleLabels: els.slice(0, 5).map((e) => (e.textContent || "").trim()),
        };
      }`,
    });
    return call.result.value as MarkerInfo;
  } catch (err) {
    return { error: (err as Error).message };
  }
}

interface HintRun {
  cold: HintTiming;
  warm: HintTiming | null;
  markers: MarkerInfo | { error: string } | null;
  screenshot: string | null;
}

async function hintRun(ctx: BrowserContext, subject: Subject, obs: HintObservation, url: string, validate: boolean): Promise<HintRun> {
  const page = await ctx.newPage();
  try {
    await page.addInitScript(timerScript(obs));
    const cdp = await ctx.newCDPSession(page);
    await page.goto(url, { waitUntil: "load" });
    await Bun.sleep(IDLE_MS);
    const cold = await timedF(page, "cold");
    let markers: HintRun["markers"] = null;
    let screenshot: string | null = null;
    if (validate && cold.ms !== null) {
      screenshot = join(OUT_DIR, `${subject.name}-heavy-hints.png`);
      await page.screenshot({ path: screenshot });
      markers = await inspectMarkers(cdp, obs.markers);
    }
    let warm: HintTiming | null = null;
    await page.keyboard.press("Escape");
    if (obs.warm !== null && cold.ms !== null) {
      if (await waitPredicateFalse(page, "cold")) {
        await Bun.sleep(300);
        warm = await timedF(page, "warm");
        await page.keyboard.press("Escape");
      } else {
        warm = { ms: null, deliveryGapMs: null, startInBounds: false, problem: "hints still present 3 s after Escape" };
      }
    }
    return { cold, warm, markers, screenshot };
  } finally {
    await page.close();
  }
}

// ---------- orchestration ----------

interface LaunchRecord {
  round: number;
  runs: number;
  loadavgStart: number[];
  loadavgEnd: number[];
  extraTabsClosed: string[];
}

interface Results {
  load: Record<PageName, LoadSample[]>;
  coldMs: number[];
  warmMs: number[];
  gaps: number[];
  hintProblems: string[];
  outOfBounds: number;
  /** From the discarded warm-up run of each launch. */
  validation: { screenshot: string | null; markers: HintRun["markers"]; predicateFalseBeforeF: boolean; coldMs: number | null }[];
  launches: LaunchRecord[];
}

const blank = (): Results => ({
  load: { heavy: [], frames: [] },
  coldMs: [],
  warmMs: [],
  gaps: [],
  hintProblems: [],
  outOfBounds: 0,
  validation: [],
  launches: [],
});

const log = (msg: string) => console.error(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);

async function runLaunch(
  subject: Subject,
  prepared: Prepared,
  round: number,
  runs: number,
  into: Results,
): Promise<string> {
  const session = await launchSession({ extension: prepared.dir, generated: BENCH_PAGES, viewport: VIEWPORT });
  const braveVersion = session.context.browser()?.version() ?? "?";
  try {
    // Extensions open onboarding/options tabs on install; let them, then close them.
    await Bun.sleep(3000);
    const extra = session.context.pages().map((p) => p.url()).filter((u) => u !== "about:blank");
    await session.closePages();
    await Bun.sleep(1000);
    await session.closePages();
    const record: LaunchRecord = { round, runs, loadavgStart: loadavg(), loadavgEnd: [], extraTabsClosed: extra };
    const url = (name: PageName) => session.url(PAGE_PATHS[name]);

    for (const name of ["heavy", "frames"] as const) {
      await loadOnce(session.context, url(name)); // warm-up, discarded
      for (let i = 0; i < runs; i++) into.load[name].push(await loadOnce(session.context, url(name)));
      log(`${subject.name} r${round + 1} ${name} load x${runs}`);
    }

    const obs = subject.hints;
    if (obs) {
      for (let i = -1; i < runs; i++) {
        const validate = i === -1;
        const r = await hintRun(session.context, subject, obs, url("heavy"), validate);
        if (validate) {
          into.validation.push({
            screenshot: r.screenshot,
            markers: r.markers,
            predicateFalseBeforeF: r.cold.problem !== "predicate already true before f",
            coldMs: r.cold.ms,
          });
          continue; // the warm-up run is not a sample
        }
        for (const [kind, t] of [["cold", r.cold], ["warm", r.warm]] as const) {
          if (!t) continue;
          if (t.ms === null) into.hintProblems.push(`${kind}: ${t.problem}`);
          else {
            (kind === "cold" ? into.coldMs : into.warmMs).push(t.ms);
            if (t.deliveryGapMs !== null) into.gaps.push(t.deliveryGapMs);
            if (!t.startInBounds) into.outOfBounds++;
          }
        }
      }
      log(`${subject.name} r${round + 1} hints x${runs}`);
    }
    record.loadavgEnd = loadavg();
    into.launches.push(record);
    return braveVersion;
  } finally {
    await session.close();
  }
}

// ---------- reporting ----------

const fmt = (n: number, digits = 1) => (Number.isFinite(n) ? n.toFixed(digits) : "n/a");
const cell = (samples: number[], digits = 1) => (samples.length ? `${fmt(median(samples), digits)} [${fmt(p95(samples), digits)}]` : "n/a");
const delta = (v: number, base: number, digits = 1) => (Number.isFinite(v) && Number.isFinite(base) ? `${v - base >= 0 ? "+" : ""}${fmt(v - base, digits)}` : "n/a");

const LOAD_COLUMNS: [LoadMetric, string, number][] = [
  ["ScriptDuration", "Script ms", 1],
  ["TaskDuration", "Task ms", 1],
  ["LayoutDuration", "Layout ms", 1],
  ["JSHeapUsedMB", "JS heap MB", 1],
];

function loadTable(results: Map<string, Results>, versions: Map<string, string>, page: PageName): string {
  const header = ["Subject", "Version", ...LOAD_COLUMNS.flatMap(([, label]) => [`${label} med [p95]`, "Δ med"])];
  const base = results.get("none");
  const rows = [...results].map(([name, r]) => {
    const cells = LOAD_COLUMNS.flatMap(([metric, , digits]) => {
      const samples = r.load[page].map((s) => s[metric]);
      const baseSamples = base?.load[page].map((s) => s[metric]) ?? [];
      return [cell(samples, digits), name === "none" ? "-" : delta(median(samples), median(baseSamples), digits)];
    });
    return [name, versions.get(name) ?? "", `n=${r.load[page].length}`, ...cells];
  });
  // `n` goes in the Version column to keep the table narrow.
  const body = rows.map(([name, version, n, ...cells]) => [name, `${version}, ${n}`, ...cells]);
  return table(header, body as string[][]);
}

function table(header: string[], rows: string[][]): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n");
}

function hintTable(results: Map<string, Results>, versions: Map<string, string>): string {
  const header = ["Subject", "Cold ms med [p95] (min-max)", "Warm ms med [p95] (min-max)", "Hints on heavy", "Delivery gap ms (med)", "Samples cold/warm"];
  const range = (s: number[]) => (s.length ? ` (${fmt(Math.min(...s))}-${fmt(Math.max(...s))})` : "");
  const rows: string[][] = [];
  for (const subject of SUBJECTS) {
    const r = results.get(subject.name);
    if (!r || !subject.hints) continue;
    const m = r.validation.map((v) => v.markers).find((x): x is MarkerInfo => x !== null && "count" in x);
    const warm = subject.hints.warm === null ? "not measured" : `${cell(r.warmMs)}${range(r.warmMs)}`;
    rows.push([
      `${subject.name} ${versions.get(subject.name) ?? ""}`.trim(),
      `${cell(r.coldMs)}${range(r.coldMs)}`,
      warm,
      m ? `${m.count} (${m.inViewport} in view)` : "n/a",
      fmt(median(r.gaps), 2),
      `${r.coldMs.length}/${r.warmMs.length}`,
    ]);
  }
  return table(header, rows);
}

// ---------- main ----------

const chosen = SUBJECTS.filter((s) => !ONLY || ONLY.includes(s.name));
const startedAt = new Date();
const loadavgBefore = loadavg();
const prepared = new Map<string, Prepared>();
for (const s of chosen) prepared.set(s.name, await s.prepare());

const results = new Map<string, Results>(chosen.map((s) => [s.name, blank()]));
let braveVersion = "?";
const rounds = [chosen, [...chosen].reverse()];
const perRound = [Math.ceil(RUNS / 2), Math.floor(RUNS / 2)];
for (const [round, order] of rounds.entries()) {
  const runs = perRound[round] ?? 0;
  if (runs === 0) continue;
  log(`round ${round + 1}: ${order.map((s) => s.name).join(" > ")} (${runs} runs each)`);
  for (const subject of order) {
    const info = prepared.get(subject.name)!;
    braveVersion = await runLaunch(subject, info, round, runs, results.get(subject.name)!);
  }
}
const loadavgAfter = loadavg();

const versions = new Map([...prepared].map(([name, p]) => [name, p.version]));
const fmtLoad = (l: number[]) => l.map((x) => x.toFixed(2)).join(" ");
const out: string[] = [];
out.push(`# vimiumlike vs the field: Brave ${braveVersion}, headless, viewport ${VIEWPORT.width}x${VIEWPORT.height}\n`);
out.push(`${new Date().toISOString()}; ${RUNS} measured runs per subject (${perRound.join("+")} over two rounds, order reversed in round 2), plus one discarded warm-up per launch; each cell is median [p95].`);
out.push(`Machine: ${cpus()[0]?.model ?? "?"} x${cpus().length}; load average (1/5/15 min) before ${fmtLoad(loadavgBefore)}, after ${fmtLoad(loadavgAfter)}. Other processes on this machine perturb absolute numbers; compare rows within one table.\n`);

for (const [page, blurb] of [
  ["heavy", "heavy page (~19.6k elements, ~2.4k links, nested scrollers, open shadow roots)"],
  ["frames", `frames page (top page + ${FRAME_COUNT} same-origin iframes; same-origin frames share the renderer, so their work is included in these metrics)`],
] as const) {
  out.push(`## Load cost, ${blurb}\n`);
  out.push(`Performance.getMetrics ${IDLE_MS} ms after \`load\`; Δ = median minus \`none\`.\n`);
  out.push(loadTable(results, versions, page));
  out.push("");
}

out.push("## Hint latency and count on the heavy page\n");
out.push(hintTable(results, versions));
out.push("");
out.push("Methods:");
out.push("- Start: `event.timeStamp` of the trusted `f` keydown, read by a window-capture listener installed with addScriptToEvaluateOnNewDocument (runs before any content script). End: first microtask in which the subject's predicate holds, checked after every script that changes the page; style, layout, and paint come after it. Delivery gap = listener time minus event time (IPC + queueing), identical for every subject.");
for (const s of chosen) {
  if (!s.hints) continue;
  out.push(`- ${s.name}: ${s.hints.how}.${s.hints.warm === null ? ` Warm not measured: ${s.hints.warmNote}.` : ""}`);
}
out.push("- Hint counts are read from the marker DOM through CDP (closed shadow roots included) and are a coverage sanity figure, not a score: each tool decides differently what is clickable.");
out.push("");

const problems: string[] = [];
for (const [name, r] of results) {
  const v = r.validation;
  if (name !== "none" && v.length === 0 && SUBJECTS.find((s) => s.name === name)?.hints) problems.push(`${name}: no validation run`);
  for (const x of v) {
    const m = x.markers;
    if (x.coldMs === null) problems.push(`${name}: validation run never saw hints`);
    else if (m && "error" in m) problems.push(`${name}: marker inspection failed: ${m.error}`);
    else if (m && (m.count === 0 || m.labelled !== m.count)) problems.push(`${name}: markers unlabelled (${m.labelled}/${m.count})`);
    if (!x.predicateFalseBeforeF) problems.push(`${name}: predicate was true before f`);
  }
  if (r.hintProblems.length) problems.push(`${name}: ${r.hintProblems.length} failed hint samples (${[...new Set(r.hintProblems)].join("; ")})`);
  if (r.outOfBounds) problems.push(`${name}: ${r.outOfBounds} samples whose start timestamp was outside [page clock before press, listener time]`);
  const frames = r.load.frames.map((s) => s.Frames);
  if (frames.length && Math.min(...frames) < FRAME_COUNT + 1) problems.push(`${name}: frames page reported only ${Math.min(...frames)} frames`);
  const extra = r.launches.flatMap((l) => l.extraTabsClosed);
  if (extra.length) problems.push(`${name}: closed install-time tabs: ${[...new Set(extra)].join(", ")}`);
}
out.push("Checks:");
out.push(problems.length ? problems.map((p) => `- ${p}`).join("\n") : "- every predicate was false before `f` and true with labelled markers on screen; every sample valid.");
const shots = new Set([...results].flatMap(([, r]) => r.validation.map((v) => v.screenshot).filter((p): p is string => p !== null)));
out.push(`- Hint screenshots (predicate true, taken in each launch's warm-up run; the last launch wins): ${[...shots].map((p) => p.replace(`${resolve(import.meta.dir, "..", "..")}/`, "")).join(", ")}`);

console.log(out.join("\n"));

await mkdir(OUT_DIR, { recursive: true });
const jsonPath = join(OUT_DIR, `compare-${startedAt.toISOString().replace(/[:.]/g, "-")}.json`);
await Bun.write(
  jsonPath,
  JSON.stringify(
    {
      startedAt: startedAt.toISOString(),
      brave: braveVersion,
      runs: RUNS,
      runsPerRound: perRound,
      idleMs: IDLE_MS,
      viewport: VIEWPORT,
      machine: { cpu: cpus()[0]?.model, cpus: cpus().length, loadavgBefore, loadavgAfter },
      subjects: Object.fromEntries([...prepared].map(([name, p]) => [name, { version: p.version, manifestVersion: p.manifestVersion, dir: p.dir }])),
      hintObservation: Object.fromEntries(chosen.filter((s) => s.hints).map((s) => [s.name, s.hints])),
      results: Object.fromEntries(results),
      problems,
    },
    null,
    2,
  ),
);
console.error(`JSON: ${jsonPath}`);
