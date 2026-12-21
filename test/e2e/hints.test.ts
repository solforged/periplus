import { expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { clicks, keys, modeOf, scrollOf, typeLabel, until, visibleHints, waitForHints, waitForMode, waitForNoHints } from "./harness";
import { useEnv } from "./setup";

const env = useEnv();

const VISIBLE_CLICKABLES = ["link-one", "link-two", "button", "role-button", "pointer"];

const resetClicks = (page: Page) =>
  page.evaluate(() => {
    window.__clicks.length = 0;
  });

test("f shows one hint per visible clickable and none for hidden, off-screen, or covered ones", async () => {
  const page = await env().open("/hints.html");
  await keys(page, "f");
  const labels = await waitForHints(page, VISIBLE_CLICKABLES.length);
  expect(new Set(labels).size).toBe(labels.length);
  expect(await modeOf(page)).toBe("hints");
});

test("typing a hint's label activates the element it marks, for every hinted element", async () => {
  const page = await env().open("/hints.html");
  await keys(page, "f");
  const count = (await waitForHints(page)).length;
  await page.keyboard.press("Escape");
  await waitForNoHints(page);
  const activated: string[] = [];
  for (let i = 0; i < count; i++) {
    await keys(page, "f");
    const labels = await waitForHints(page);
    expect(labels).toHaveLength(count);
    await resetClicks(page);
    await typeLabel(page, labels[i] ?? "");
    await until(async () => (await clicks(page)).length > 0, { message: `a click after typing "${labels[i]}"` });
    await waitForNoHints(page);
    await Bun.sleep(50);
    const seen = await clicks(page);
    expect(seen).toHaveLength(1);
    activated.push(seen[0] ?? "");
    await waitForMode(page, "normal");
  }
  // Exactly the five visible clickables: hidden, off-screen and covered elements never had a hint.
  expect(activated.sort()).toEqual([...VISIBLE_CLICKABLES].sort());
});

test("Escape removes the hints and keys go back to normal", async () => {
  const page = await env().open("/hints.html");
  await keys(page, "f");
  await waitForHints(page);
  await page.keyboard.press("Escape");
  await waitForNoHints(page);
  await waitForMode(page, "normal");
  await keys(page, "j");
  await until(async () => (await scrollOf(page)).top > 0, { message: "j to scroll after Escape" });
  expect(await clicks(page)).toEqual([]);
});

test("Backspace un-narrows the hints", async () => {
  const page = await env().open("/narrow.html");
  await keys(page, "f");
  const labels = await waitForHints(page, 30);
  const target = labels.find((l) => l.length >= 2);
  expect(target).toBeDefined();
  const first = (target ?? "")[0]?.toLowerCase() ?? "";

  await keys(page, first);
  const narrowed = await until(
    async () => {
      const now = await visibleHints(page);
      return now.length < labels.length && now;
    },
    { message: "typing a label's first character to narrow the hints" },
  );
  expect(narrowed.length).toBeGreaterThan(0);
  expect(narrowed.every((l) => l.toLowerCase().startsWith(first))).toBe(true);
  expect(await modeOf(page)).toBe("hints");

  await page.keyboard.press("Backspace");
  await until(async () => (await visibleHints(page)).length === labels.length, { message: "Backspace to bring all hints back" });
  expect(await clicks(page)).toEqual([]);

  // The hints still work after un-narrowing.
  await typeLabel(page, target ?? "");
  await until(async () => (await clicks(page)).length === 1, { message: "the full label to click one link" });
});

test("f and the label typed back to back, with the engine still loading, still activate", async () => {
  const page = await env().open("/single-link.html");
  await keys(page, "f");
  const [label] = await waitForHints(page, 1);
  expect(label).toBeDefined();
  await page.keyboard.press("Escape");
  await waitForNoHints(page);

  for (let round = 0; round < 3; round++) {
    await page.reload();
    await waitForMode(page, "normal");
    // One call, no waiting in between: the engine is cold on a fresh document.
    await page.keyboard.type(`f${(label ?? "").toLowerCase()}`);
    await page.waitForURL(/\/target\.html$/);
    await page.goBack();
    await waitForMode(page, "normal");
  }
});

test("two-character labels typed straight after f on a cold engine hit the same link as on a warm one", async () => {
  const page = await env().open("/narrow.html");
  await keys(page, "f");
  const labels = await waitForHints(page, 30);
  const label = labels.find((l) => l.length >= 2) ?? "";
  expect(label).not.toBe("");
  await page.keyboard.press("Escape");
  await waitForNoHints(page);

  await page.reload();
  await waitForMode(page, "normal");
  await page.keyboard.type(`f${label.toLowerCase()}`);
  const cold = await until(async () => (await clicks(page))[0], { message: "the cold run to click a link" });

  await resetClicks(page);
  await waitForMode(page, "normal");
  await keys(page, "f");
  await waitForHints(page, 30);
  await typeLabel(page, label);
  const warm = await until(async () => (await clicks(page))[0], { message: "the warm run to click a link" });
  expect(cold).toBe(warm);
});

test("F opens the link in a background tab and leaves the current page in front", async () => {
  const page = await env().open("/single-link.html");
  const created = env().context.waitForEvent("page");
  await keys(page, "F");
  const [label] = await waitForHints(page, 1);
  await typeLabel(page, label ?? "");
  const tab = await created;
  await tab.waitForURL(/\/target\.html$/);
  expect(page.url()).toEndWith("/single-link.html");
  expect((await env().activeTab()).url).toEndWith("/single-link.html");
});
