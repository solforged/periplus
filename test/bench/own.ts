// Perf benchmark of periplus's test build (not part of `bun run e2e`): `bun run bench`
// Loads dist-test/ into Brave and measures, on the heavy generated page (~20k elements, ~2k links,
// nested scroll containers, open shadow roots):
//   a) navigation start -> <html data-periplus-mode> appears (the content script is live and handling keys)
//   b) pressing `f` -> first [data-periplus-hint] in the DOM, cold (first `f` on a fresh document) and warm
//      (a second `f` on the same document)
// Times are taken inside the page with performance.now(), so CDP round trips do not count.
// BENCH_RUNS=n changes the sample count (default 15). dist-test/ is unminified: expect release to be faster.
// For the comparison against other extensions see compare.ts (`bun run bench:compare`).
import { launch, waitForHints, waitForMode, waitForNoHints } from "../e2e/harness";
import { BENCH_PAGES } from "./pages";

const RUNS = Number(process.env.BENCH_RUNS ?? 15);

/** Runs before the page's own scripts (and the content script): timestamps for the three events we measure. */
const TIMER = `(() => {
  const t = (window.__bench = { mode: null, f: null, hint: null });
  const watched = new WeakSet();
  const checkHint = (root) => {
    if (t.f !== null && t.hint === null && root.querySelector("[data-periplus-hint]")) t.hint = performance.now();
  };
  const scan = () => {
    const html = document.documentElement;
    if (t.mode === null && html.hasAttribute("data-periplus-mode")) t.mode = performance.now();
    const root = html.querySelector(":scope > periplus-overlay")?.shadowRoot;
    if (root && !watched.has(root)) {
      watched.add(root);
      new MutationObserver(() => checkHint(root)).observe(root, { childList: true, subtree: true, attributes: true });
    }
    if (root) checkHint(root);
  };
  const watchRoot = () => {
    new MutationObserver(scan).observe(document.documentElement, { attributes: true, attributeFilter: ["data-periplus-mode"], childList: true });
    scan();
  };
  if (document.documentElement) watchRoot();
  else new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); watchRoot(); } }).observe(document, { childList: true });
  window.addEventListener("keydown", (e) => { if (e.key === "f" && t.f === null) t.f = performance.now(); }, true);
})();`;

declare global {
  interface Window {
    __bench: { mode: number | null; f: number | null; hint: number | null };
  }
}

interface Stats {
  first: number;
  median: number;
  p95: number;
  min: number;
  max: number;
}

function stats(samples: number[]): Stats {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] ?? NaN;
  return { first: samples[0] ?? NaN, median: at(0.5), p95: at(0.95), min: sorted[0] ?? NaN, max: sorted.at(-1) ?? NaN };
}

const env = await launch(BENCH_PAGES);
try {
  const ready: number[] = [];
  const cold: number[] = [];
  const warm: number[] = [];
  let shape = "";
  let hintCount = 0;

  for (let run = 0; run < RUNS; run++) {
    const page = await env.context.newPage();
    await page.addInitScript(TIMER);
    await page.goto(env.url("/heavy.html"));
    await waitForMode(page, "normal");
    if (run === 0) {
      shape = await page.evaluate(
        () => `${document.querySelectorAll("*").length} elements, ${document.querySelectorAll("a").length} links in the light DOM`,
      );
    }
    const t = await page.evaluate(() => window.__bench);
    if (t.mode === null) throw new Error("data-periplus-mode appeared but the timer did not see it");
    ready.push(t.mode);

    for (const bucket of [cold, warm]) {
      await page.evaluate(() => {
        window.__bench.f = null;
        window.__bench.hint = null;
      });
      await page.keyboard.press("f");
      const labels = await waitForHints(page);
      hintCount = labels.length;
      const { f, hint } = await page.evaluate(() => window.__bench);
      if (f === null || hint === null) throw new Error(`timer missed an event: f=${f} hint=${hint}`);
      bucket.push(hint - f);
      await page.keyboard.press("Escape");
      await waitForNoHints(page);
    }
    await page.close();
  }

  const rows: [string, Stats][] = [
    ["ready (navigation start -> data-periplus-mode)", stats(ready)],
    ["hints, cold (f -> first hint)", stats(cold)],
    ["hints, warm (f -> first hint)", stats(warm)],
  ];
  const num = (n: number) => n.toFixed(1).padStart(8);
  console.log(`\nPage: ${shape}; ${hintCount} hints in view. ${RUNS} runs, times in ms (dist-test, unminified).\n`);
  console.log(`${"".padEnd(48)}${["first", "median", "p95", "min", "max"].map((h) => h.padStart(8)).join("")}`);
  for (const [name, s] of rows) console.log(`${name.padEnd(48)}${[s.first, s.median, s.p95, s.min, s.max].map(num).join("")}`);
} finally {
  await env.close();
}
