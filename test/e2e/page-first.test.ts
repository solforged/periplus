// Sites in config.pageFirst: their own shortcuts come first. The test build adds page-first.localhost, with "d" as
// a key that always goes to the page. page-first.html takes "j" (cancels it), "G" (stops it), and "i" (moves focus).
import { expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { config } from "../../src/config";
import { clicks, keys, modeOf, pageKeys, scrollOf, settled, typeLabel, until, visibleHints, waitForHints, waitForNoHints } from "./harness";
import { useEnv } from "./setup";

const env = useEnv();

const open = () => env().open("/page-first.html", { host: "page-first.localhost" });

const seen = async (page: Page): Promise<string> => (await pageKeys(page)).map((k) => k.key).join("");

/** What the focus-page shortcut (Alt+Shift+K) does; Playwright cannot press extension shortcuts. */
async function focusPage(page: Page): Promise<void> {
  await page.bringToFront();
  const worker = await env().worker();
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id === undefined) throw new Error("no active tab");
    await chrome.tabs.sendMessage(tab.id, { kind: "focusPage" }, { frameId: 0 });
  });
}

for (const [key, how] of [
  ["j", "cancels"],
  ["G", "stops"],
  ["d", "is configured to get"],
] as const) {
  test(`a key the page ${how} does nothing here`, async () => {
    // Control: elsewhere the same page is scrolled.
    const control = await env().open("/page-first.html");
    await keys(control, key);
    await until(async () => (await scrollOf(control)).top > 0, { message: `${key} to scroll elsewhere` });

    const page = await open();
    await keys(page, key);
    // k is free: once it has acted, the key before it would have too.
    await page.evaluate(() => scrollTo(0, 1000));
    await keys(page, "k");
    expect((await settled(page)).top).toBe(1000 - config.scrollStep);
    expect(await seen(page)).toContain(key);
  });
}

test("a key that moves focus into a field does nothing here", async () => {
  const page = await open();
  await keys(page, "i");
  expect(await modeOf(page)).toBe("normal"); // not insert
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("search");
});

test("keys the page leaves alone act, and the page sees them go down and up", async () => {
  const page = await open();
  await keys(page, "f");
  await waitForHints(page, 2);
  expect(await seen(page)).toBe("f");
  expect(await page.evaluate(() => window.__ups)).toEqual(["f"]);

  // Hints have the keyboard to themselves, even for keys the page takes.
  await keys(page, "j");
  await page.keyboard.press("Escape");
  await waitForNoHints(page);
  expect(await seen(page)).toBe("f");

  await page.evaluate(() => scrollTo(0, 1000));
  await keys(page, "gg");
  await until(async () => (await scrollOf(page)).top === 0, { message: "gg to scroll to the top" });
});

test("after the focus-page shortcut, one command is ours", async () => {
  const page = await open();
  await focusPage(page);
  await keys(page, "d");
  const { top, client } = await settled(page);
  expect(top).toBe(client / 2);
  expect(await seen(page)).toBe("");

  await keys(page, "d");
  await until(async () => (await seen(page)) === "d", { message: "the page to get the second d" });
  expect((await settled(page)).top).toBe(top);
});

test("the focus-page shortcut reaches hints on a site that uses f itself", async () => {
  const page = await open();
  await keys(page, "k"); // pages add listeners at any time, also after a key we have looked at
  await page.evaluate(() => addEventListener("keydown", (e) => e.preventDefault()));
  await keys(page, "f");
  await until(async () => (await seen(page)) === "kf", { message: "the page to get f" });
  expect(await visibleHints(page)).toEqual([]);

  await focusPage(page);
  await keys(page, "f");
  const labels = await waitForHints(page, 2);
  await typeLabel(page, labels[1]!);
  await until(async () => (await clicks(page)).includes("button"), { message: "the button to be clicked" });
});
