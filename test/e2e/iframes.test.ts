// Keys aimed at an iframe never reach the top frame's content script, which never acts on the top page for them.
// Hints cover what is in the iframes on screen; the top frame shows them and keeps the keyboard.
import { expect, test } from "bun:test";
import type { Frame, Page } from "playwright-core";
import { clicks, keys, modeOf, scrollOf, typeLabel, until, waitForHints } from "./harness";
import { useEnv } from "./setup";

const env = useEnv();

const frameOf = (page: Page, name: string) =>
  until(() => page.frames().find((f) => f.url().includes(name)), { message: `frame ${name}` });

/** Clicks inside the frame and waits until the browser has moved keyboard focus there (it is asynchronous). */
async function focusFrame(frame: Frame, selector: string, position?: { x: number; y: number }): Promise<void> {
  await frame.locator(selector).click({ position });
  await until(() => frame.evaluate(() => document.hasFocus()), { message: "the iframe to have focus" });
}

const FRAME_PAGE_CSS = "body { margin: 0; } iframe { display: block; width: 400px; height: 100px; margin: 8px; } .tall { height: 8000px; }";

/** Opens a page whose body is `html` (PORT is the server's port), waits for its iframes, and returns the one showing `name`. */
async function embed(html: string, name: string): Promise<{ page: Page; frame: Frame }> {
  const page = await env().open("/scroll.html");
  await page.evaluate(
    ([body, css]) => {
      document.body.innerHTML = `<style>${css}</style>${body.replaceAll("PORT", location.port)}<div class="tall"></div>`;
    },
    [html, FRAME_PAGE_CSS] as const,
  );
  const count = html.split("<iframe").length - 1;
  const loading = () => page.frames().filter((f) => f !== page.mainFrame() && f.url().startsWith("http"));
  await until(() => loading().length >= count, { message: `${count} iframes` });
  const frame = await frameOf(page, name);
  await Promise.all(loading().map((f) => f.waitForLoadState("load")));
  return { page, frame };
}

/** Where the hint markers are, in the top frame's viewport. */
const markers = (page: Page) =>
  page.evaluate(() =>
    [...(document.querySelector("periplus-overlay")?.shadowRoot?.querySelectorAll("[data-periplus-hint]") ?? [])].map((el) => {
      const { left, top } = el.getBoundingClientRect();
      return { label: el.getAttribute("data-periplus-hint") ?? "", left, top };
    }),
  );

/** The label of the marker on the element matching `selector` in `frame`: the mouse at the marker is over that element. */
async function labelOf(page: Page, frame: Frame, selector: string): Promise<string> {
  const all = await markers(page);
  for (const { label, left, top } of all) {
    await page.mouse.move(left + 2, top + 2);
    if (await frame.evaluate((s) => document.querySelector(s)?.matches(":hover") === true, selector)) return label;
  }
  throw new Error(`no hint on ${selector}; hints: ${JSON.stringify(all)}`);
}

const hudText = (page: Page) =>
  page.evaluate(() => {
    const hud = document.querySelector("periplus-overlay")?.shadowRoot?.querySelector<HTMLElement>("[data-periplus-hud]");
    return hud && !hud.hidden ? hud.textContent : null;
  });

const LAYOUTS: [what: string, html: string][] = [
  ["an iframe of the same site", '<iframe src="/frame-hints.html"></iframe>'],
  ["an iframe of another site", '<iframe src="http://127.0.0.1:PORT/frame-hints.html"></iframe>'],
  [
    "a bordered, padded, and scaled iframe",
    `<iframe src="http://127.0.0.1:PORT/frame-hints.html"
      style="margin: 40px; border: 5px solid; padding: 12px; transform: scale(0.75); transform-origin: 0 0"></iframe>`,
  ],
  ["an iframe in an iframe", '<iframe src="http://127.0.0.1:PORT/frame-nest.html"></iframe>'],
];

for (const [what, html] of LAYOUTS) {
  test(`hints in ${what} mark its controls, click them, and leave the keyboard with the page`, async () => {
    const { page, frame } = await embed(html, "frame-hints.html");
    for (const id of ["link", "button", "pointer"]) {
      await keys(page, "f");
      await waitForHints(page, 3);
      await typeLabel(page, await labelOf(page, frame, `#${id}`));
      await until(() => frame.evaluate((wanted) => window.__clicks.at(-1) === wanted, id), { message: `a click on #${id}` });
    }
    expect(await frame.evaluate(() => window.__clicks)).toEqual(["link", "button", "pointer"]);
    await keys(page, "j");
    await until(async () => (await scrollOf(page)).top > 0, { message: "j to scroll the top page" });
  });
}

test("hints on the page and in its iframes share one set of labels, none a prefix of another", async () => {
  const { page, frame } = await embed(
    `<a href="#a" onclick="__clicks.push('top')">Top</a> <a href="#b">Other</a>
     <iframe src="http://127.0.0.1:PORT/frame-hints.html"></iframe><iframe src="/frame-hints.html"></iframe>`,
    "127.0.0.1",
  );
  await keys(page, "f");
  const labels = (await waitForHints(page, 8)).sort();
  for (let i = 1; i < labels.length; i++) expect(labels[i]!.startsWith(labels[i - 1]!)).toBe(false);
  const top = (await markers(page)).sort((a, b) => a.top - b.top || a.left - b.left)[0];
  await typeLabel(page, top?.label ?? "");
  await until(async () => (await clicks(page)).length === 1, { message: "the top page's link to be clicked" });
  expect(await frame.evaluate(() => window.__clicks)).toEqual([]);
});

const UNHINTED: [what: string, html: string][] = [
  ["on an excluded site", '<iframe src="http://excluded.localhost:PORT/frame-hints.html"></iframe>'],
  [
    "covered by the page",
    '<iframe src="/frame-hints.html"></iframe><div style="position: fixed; inset: 0; background: #ccc"></div>',
  ],
  ["scrolled off screen", '<div class="tall"></div><iframe src="/frame-hints.html"></iframe>'],
];

for (const [what, html] of UNHINTED) {
  test(`an iframe ${what} gets no hints`, async () => {
    const { page } = await embed(html, "frame-hints.html");
    await keys(page, "f");
    await until(async () => (await hudText(page)) === "Nothing to click here", { message: "the HUD to say there is nothing" });
    expect(await markers(page)).toEqual([]);
    await keys(page, "j");
    await until(async () => (await scrollOf(page)).top > 0, { message: "j to scroll: the hints have ended" });
  });
}

test("a hint on an iframe's text field focuses it for typing, and Escape gives the keyboard back", async () => {
  const { page, frame } = await embed('<iframe src="http://127.0.0.1:PORT/frame-input.html"></iframe>', "frame-input.html");
  await keys(page, "f");
  await waitForHints(page, 1);
  await typeLabel(page, await labelOf(page, frame, "#field"));
  await until(() => frame.evaluate(() => document.hasFocus()), { message: "the iframe to have focus" });
  await keys(page, "jj");
  await until(async () => (await frame.locator("#field").inputValue()) === "jj", { message: "the field to receive jj" });
  expect((await scrollOf(page)).top).toBe(0);
  await page.keyboard.press("Escape");
  await until(() => frame.evaluate(() => !document.hasFocus()), { message: "the iframe to lose focus" });
  await keys(page, "j");
  await until(async () => (await scrollOf(page)).top > 0, { message: "j to scroll the top page" });
});

test("F on an iframe's link opens it in a background tab", async () => {
  const { page, frame } = await embed('<iframe src="http://127.0.0.1:PORT/frame-hints.html"></iframe>', "frame-hints.html");
  const created = env().context.waitForEvent("page");
  await keys(page, "F");
  await waitForHints(page, 3);
  await typeLabel(page, await labelOf(page, frame, "#link"));
  await (await created).waitForURL(/\/target\.html$/);
  expect((await env().activeTab()).url).toEndWith("/scroll.html");
});

test("a target=_top link in another site's iframe navigates the page, but cannot run a script in it", async () => {
  const { page, frame } = await embed('<iframe src="http://127.0.0.1:PORT/frame-top-links.html"></iframe>', "frame-top-links.html");
  await keys(page, "f");
  await waitForHints(page, 2);
  await typeLabel(page, await labelOf(page, frame, "#script"));
  await keys(page, "f"); // a round trip through the same path, after which the script would have run
  await waitForHints(page, 2);
  expect(await page.title()).not.toBe("injected");
  await typeLabel(page, await labelOf(page, frame, "#leave"));
  await page.waitForURL(/127\.0\.0\.1:\d+\/target\.html$/);
});

test("control: j scrolls the top page when focus is on the page", async () => {
  const page = await env().open("/iframes.html");
  await keys(page, "j");
  await until(async () => (await scrollOf(page)).top > 0, { message: "j to scroll the top page" });
});

test("j typed into a cross-origin iframe's input goes to the input, not the page", async () => {
  const page = await env().open("/iframes.html");
  const frame = await frameOf(page, "frame-input.html");
  await focusFrame(frame, "#field");
  await keys(page, "j");
  await until(async () => (await frame.locator("#field").inputValue()) === "j", { message: "the input to receive j" });
  await Bun.sleep(300);
  expect((await scrollOf(page)).top).toBe(0);
  expect(await modeOf(page)).toBe("normal");
});

test("j with focus on a cross-origin iframe's body does not scroll the top page", async () => {
  const page = await env().open("/iframes.html");
  const frame = await frameOf(page, "frame-plain.html");
  await focusFrame(frame, "body", { x: 10, y: 10 });
  await keys(page, "j");
  await until(async () => (await frame.evaluate(() => window.__keys.map((k) => k.key))).includes("j"), {
    message: "the iframe to receive j",
  });
  await Bun.sleep(300);
  expect((await scrollOf(page)).top).toBe(0);
  expect(await modeOf(page)).toBe("normal");
});
