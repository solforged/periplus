import { expect, test } from "bun:test";
import { config } from "../../src/config";
import { keys, scrollOf, settled, until, waitForHints } from "./harness";
import { useEnv } from "./setup";

const env = useEnv();

test("j scrolls down", async () => {
  const page = await env().open("/scroll.html");
  expect((await scrollOf(page)).top).toBe(0);
  await keys(page, "j");
  await until(async () => (await scrollOf(page)).top > 0, { message: "j to increase scrollY" });
});

test("G reaches the bottom and gg returns to the top", async () => {
  const page = await env().open("/scroll.html");
  await keys(page, "G");
  await until(async () => {
    const s = await scrollOf(page);
    return s.max > 0 && s.top >= s.max - 1;
  }, { message: "G to reach the bottom" });
  await keys(page, "gg");
  // The browser's own smooth scrolling needs 1.5 s for this.
  await until(async () => (await scrollOf(page)).top === 0, { timeout: 1000, message: "gg to return to the top" });
});

test("quick taps each move a full step, either way", async () => {
  const page = await env().open("/scroll.html");
  await keys(page, "jjjjjk");
  expect((await settled(page)).top).toBe(4 * config.scrollStep);
});

test("holding j scrolls on without waiting for key repeat, until it is released", async () => {
  const page = await env().open("/scroll.html");
  await page.keyboard.down("j"); // Playwright sends no repeats by itself
  await until(async () => (await scrollOf(page)).top > 4 * config.scrollStep, { message: "the held j to scroll on" });
  await page.keyboard.up("j");
  await settled(page);
});

test("another key ends a held scroll whose keyup never comes", async () => {
  const page = await env().open("/scroll.html");
  await page.keyboard.down("j");
  await until(async () => (await scrollOf(page)).top > 4 * config.scrollStep, { message: "the held j to scroll on" });
  await page.keyboard.down("Meta");
  await settled(page);
});

test("j right after gg moves one step from the top", async () => {
  const page = await env().open("/scroll.html");
  await page.evaluate(() => scrollTo(0, 9000));
  await keys(page, "ggj");
  expect((await settled(page)).top).toBe(config.scrollStep);
});

test("f during a scroll shows hints where the scroll ends", async () => {
  const page = await env().open("/scroll.html");
  await page.evaluate(() => {
    document.body.insertAdjacentHTML("afterbegin", '<a href="#x" style="position: absolute; top: 500px">link</a>');
  });
  await keys(page, "df");
  await waitForHints(page, 1);
  const { top, client } = await scrollOf(page);
  expect(top).toBe(client / 2);
});

test("n right after gg stays on the match", async () => {
  const page = await env().open("/scroll.html");
  await page.evaluate(() => {
    document.body.insertAdjacentHTML("afterbegin", '<p style="position: absolute; top: 5000px">needle</p>');
  });
  await keys(page, "/needle");
  await page.keyboard.press("Enter");
  await keys(page, "ggn");
  expect((await settled(page)).top).toBeGreaterThan(4000);
});

test("j moves one section on a page with scroll snapping", async () => {
  const page = await env().open("/scroll.html");
  await page.evaluate(() => {
    document.documentElement.style.scrollSnapType = "y mandatory";
    document.body.innerHTML = '<section style="height: 100vh; scroll-snap-align: start"></section>'.repeat(5);
  });
  await keys(page, "j");
  const { top, client } = await settled(page);
  expect(top).toBe(client);
});

test("d scrolls about half a viewport", async () => {
  const page = await env().open("/scroll.html");
  await keys(page, "d");
  await until(async () => (await scrollOf(page)).top > 0, { message: "d to scroll" });
  const { top, client } = await settled(page);
  expect(top).toBeGreaterThan(client * 0.4);
  expect(top).toBeLessThan(client * 0.6);
});

test("j scrolls an inner overflow container when the body does not scroll", async () => {
  const page = await env().open("/inner-scroll.html");
  expect((await scrollOf(page)).max).toBe(0);
  expect((await scrollOf(page, "#pane")).max).toBeGreaterThan(0);
  await keys(page, "j");
  await until(async () => (await scrollOf(page, "#pane")).top > 0, { message: "j to scroll #pane" });
  expect((await scrollOf(page)).top).toBe(0);
});
