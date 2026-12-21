// Perf benchmark (not part of `bun run e2e`): bun test/e2e/bench.ts   (or `bun run bench`)
// Loads the test build into Brave and measures, on a heavy generated page (~20k elements, ~2k links,
// nested scroll containers, open shadow roots):
//   a) navigation start -> <html data-vl-mode> appears (the stub is live and handling keys)
//   b) pressing `f` -> first [data-vl-hint] in the DOM, with the engine cold (first `f` on a fresh
//      document) and warm (a second `f` on the same document)
// Times are taken inside the page with performance.now(), so CDP round trips do not count.
// BENCH_RUNS=n changes the sample count (default 15). dist-test/ is unminified: expect release to be faster.
import { launch, waitForHints, waitForMode, waitForNoHints } from "./harness";

const RUNS = Number(process.env.BENCH_RUNS ?? 15);

function heavyPage(): string {
  const parts: string[] = [];
  let link = 0;
  const row = () => `<div class="row"><a href="https://example.com/p/${link++}">Link ${link}</a><span>a</span><span>b</span><b>c</b><i>d</i><em>e</em><u>f</u></div>`;

  // Nested scroll containers at the top, so some of their links are on screen.
  for (let s = 0; s < 4; s++) {
    const inner = Array.from({ length: 40 }, () => row()).join("");
    const outer = Array.from({ length: 40 }, () => row()).join("");
    parts.push(`<div class="scroller">${outer}<div class="scroller inner">${inner}</div></div>`);
  }
  // Open shadow roots (declarative), each with links of its own.
  for (let s = 0; s < 5; s++) {
    const shadowRows = Array.from({ length: 10 }, () => row()).join("");
    parts.push(`<div class="host"><template shadowrootmode="open"><style>.row{height:24px}</style>${shadowRows}</template></div>`);
  }
  // The long page body.
  for (let s = 0; s < 105; s++) {
    parts.push(`<section><h2>Section ${s}</h2>${Array.from({ length: 20 }, () => row()).join("")}</section>`);
  }
  return `<!doctype html><meta charset="utf-8"><title>Heavy page</title>
<style>
  body { margin: 0; font: 14px sans-serif; }
  .row { height: 24px; white-space: nowrap; overflow: hidden; }
  .row > * { margin-right: 8px; }
  .scroller { height: 160px; overflow: auto; border: 1px solid #aaa; margin: 4px; }
  .scroller.inner { height: 100px; }
  .host { margin: 4px; }
</style>
${parts.join("\n")}`;
}

/** Runs before the page's own scripts (and the stub): timestamps for the three events we measure. */
const TIMER = `(() => {
  const t = (window.__bench = { mode: null, f: null, hint: null });
  const watched = new WeakSet();
  const checkHint = (root) => {
    if (t.f !== null && t.hint === null && root.querySelector("[data-vl-hint]")) t.hint = performance.now();
  };
  const scan = () => {
    const html = document.documentElement;
    if (t.mode === null && html.hasAttribute("data-vl-mode")) t.mode = performance.now();
    const root = html.querySelector(":scope > vimiumlike-overlay")?.shadowRoot;
    if (root && !watched.has(root)) {
      watched.add(root);
      new MutationObserver(() => checkHint(root)).observe(root, { childList: true, subtree: true, attributes: true });
    }
    if (root) checkHint(root);
  };
  const watchRoot = () => {
    new MutationObserver(scan).observe(document.documentElement, { attributes: true, attributeFilter: ["data-vl-mode"], childList: true });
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

const env = await launch({ "/bench.html": heavyPage() });
try {
  const stubReady: number[] = [];
  const cold: number[] = [];
  const warm: number[] = [];
  let shape = "";
  let hintCount = 0;

  for (let run = 0; run < RUNS; run++) {
    const page = await env.context.newPage();
    await page.addInitScript(TIMER);
    await page.goto(env.url("/bench.html"));
    await waitForMode(page, "normal");
    if (run === 0) {
      shape = await page.evaluate(
        () => `${document.querySelectorAll("*").length} elements, ${document.querySelectorAll("a").length} links in the light DOM`,
      );
    }
    const t = await page.evaluate(() => window.__bench);
    if (t.mode === null) throw new Error("data-vl-mode appeared but the timer did not see it");
    stubReady.push(t.mode);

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
    ["stub ready (navigation start -> data-vl-mode)", stats(stubReady)],
    ["hints, cold engine (f -> first hint)", stats(cold)],
    ["hints, warm engine (f -> first hint)", stats(warm)],
  ];
  const num = (n: number) => n.toFixed(1).padStart(8);
  console.log(`\nPage: ${shape}; ${hintCount} hints in view. ${RUNS} runs, times in ms (dist-test, unminified).\n`);
  console.log(`${"".padEnd(48)}${["first", "median", "p95", "min", "max"].map((h) => h.padStart(8)).join("")}`);
  for (const [name, s] of rows) console.log(`${name.padEnd(48)}${[s.first, s.median, s.p95, s.min, s.max].map(num).join("")}`);
} finally {
  await env.close();
}
