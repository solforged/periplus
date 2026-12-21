// Generated benchmark pages, served from memory by the fixture server.

function heavyPage(): string {
  const parts: string[] = [];
  let link = 0;
  const row = () =>
    `<div class="row"><a href="https://example.com/p/${link++}">Link ${link}</a><span>a</span><span>b</span><b>c</b><i>d</i><em>e</em><u>f</u></div>`;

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

export const FRAME_COUNT = 20;

/** A small document, embedded 20 times: models ad- and embed-heavy pages, where all_frames injection multiplies. */
function framePage(): string {
  const links = Array.from({ length: 6 }, (_, i) => `<li><a href="https://example.com/embed/${i}">Embedded link ${i}</a></li>`).join("");
  return `<!doctype html><meta charset="utf-8"><title>Embed</title>
<style>body { margin: 4px; font: 12px sans-serif; } ul { margin: 0; padding-left: 16px; }</style>
<p>An embedded widget.</p><ul>${links}</ul><button>Subscribe</button>`;
}

function framesPage(): string {
  const frames = Array.from({ length: FRAME_COUNT }, (_, i) => `<iframe src="/frame-doc.html?i=${i}" title="frame ${i}"></iframe>`).join("\n");
  return `<!doctype html><meta charset="utf-8"><title>Frames page</title>
<style>
  body { margin: 8px; font: 14px sans-serif; }
  iframe { width: 300px; height: 120px; border: 1px solid #aaa; margin: 0 8px 8px 0; vertical-align: top; }
</style>
<h1>Twenty same-origin iframes</h1>
<p><a href="https://example.com/">A link in the top page</a></p>
${frames}`;
}

/** URL path -> HTML, for the fixture server's `generated` option. */
export const BENCH_PAGES: Record<string, string> = {
  "/heavy.html": heavyPage(),
  "/frames.html": framesPage(),
  "/frame-doc.html": framePage(),
};
