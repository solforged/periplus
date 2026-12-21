// Find mode: `/` opens a bar in the overlay (data-periplus-mode=find); matches use the CSS Custom Highlight API.
import { expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { keys, modeOf, pageKeys, scrollOf, until, waitForMode } from "./harness";
import { useEnv } from "./setup";

const env = useEnv();

const FOCUSED_BAR = "document.querySelector('periplus-overlay')?.shadowRoot?.activeElement?.hasAttribute('data-periplus-find')";

/** Text of the bar's count element: "1/3", "No matches", "" (empty query), or null when there is no bar. */
const findCount = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector("periplus-overlay")?.shadowRoot?.querySelector("[data-periplus-find-count]");
    return el ? (el.textContent ?? "").trim() : null;
  });

const barValue = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector("periplus-overlay")?.shadowRoot?.querySelector("[data-periplus-find]");
    return el instanceof HTMLInputElement ? el.value : null;
  });

interface Highlights {
  all: number;
  current: number;
  currentText: string | null;
}

const highlights = (page: Page): Promise<Highlights> =>
  page.evaluate(() => {
    const all = CSS.highlights.get("periplus-find");
    const current = CSS.highlights.get("periplus-find-current");
    const first = current ? [...current][0] : undefined;
    return { all: all?.size ?? 0, current: current?.size ?? 0, currentText: first instanceof Range ? first.toString() : null };
  });

interface Selected {
  text: string;
  /** data-m of the paragraph holding the selection. */
  match: string | null;
  inView: boolean;
}

const selected = (page: Page): Promise<Selected> =>
  page.evaluate(() => {
    const sel = getSelection();
    const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    const rect = range?.getBoundingClientRect();
    const node = range?.commonAncestorContainer;
    const el = node instanceof Element ? node : (node?.parentElement ?? null);
    return {
      text: sel?.toString() ?? "",
      match: el?.closest("[data-m]")?.getAttribute("data-m") ?? null,
      inView: rect !== undefined && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight,
    };
  });

/** Presses `/` and waits until the bar is open with focus in its input. */
async function openFind(page: Page): Promise<void> {
  await keys(page, "/");
  await waitForMode(page, "find");
  await until(() => page.evaluate(FOCUSED_BAR), { message: "focus in the find bar" });
}

/** Opens the bar, types `query`, and waits for the bar's count to settle on `count`. */
async function search(page: Page, query: string, count: string): Promise<void> {
  await openFind(page);
  await keys(page, query);
  await until(async () => (await findCount(page)) === count, { message: `the count to read "${count}" for "${query}"` });
}

const waitSelected = (page: Page, match: string) =>
  until(
    async () => {
      const s = await selected(page);
      return s.match === match && s.inView && s;
    },
    { message: `match ${match} selected and in view` },
  );

test("/ opens the find bar with an empty count and focus in its input", async () => {
  const page = await env().open("/find.html");
  await openFind(page);
  expect(await modeOf(page)).toBe("find");
  expect(await findCount(page)).toBe("");
  expect(await barValue(page)).toBe("");
});

const QUERIES: [query: string, count: string, why: string][] = [
  ["needle", "1/3", "plain query"],
  ["zebra", "1/3", "all-lowercase is case-insensitive"],
  ["Zebra", "1/1", "a capital makes it case-sensitive"],
  ["ZEBRA", "1/1", "a capital makes it case-sensitive"],
  ["zEbra", "No matches", "case-sensitive with no such text"],
  ["alpha beta", "1/1", "a space matches a run of spaces"],
  ["gamma delta", "1/1", "a space matches a newline and tabs"],
  ["foobar", "1/1", "matches span inline element boundaries"],
  ["endstart", "No matches", "matches do not span block boundaries"],
  ["phantom", "1/1", "text in display:none subtrees is not counted"],
  ["nothing-here", "No matches", "no match"],
];

for (const [query, count, why] of QUERIES) {
  test(`searching "${query}" shows ${count} (${why})`, async () => {
    const page = await env().open("/find.html");
    await search(page, query, count);
    const h = await highlights(page);
    const total = count === "No matches" ? 0 : Number(count.split("/")[1]);
    expect(h.all).toBe(total);
    expect(h.current).toBe(total === 0 ? 0 : 1);
  });
}

test("the count follows the query as it is typed and edited", async () => {
  const page = await env().open("/find.html");
  await search(page, "zebra", "1/3");
  await keys(page, "q");
  await until(async () => (await findCount(page)) === "No matches", { message: "No matches for zebraq" });
  expect((await highlights(page)).all).toBe(0);
  await page.keyboard.press("Backspace");
  await until(async () => (await findCount(page)) === "1/3", { message: "Backspace to restore 1/3" });
  expect((await highlights(page)).all).toBe(3);
});

test("text that changes while the bar is open is searched as it is now", async () => {
  const page = await env().open("/find.html");
  await openFind(page);
  await page.evaluate(() => {
    document.body.innerHTML = "<p>short</p><p>needle</p>";
  });
  await keys(page, "needle");
  await until(async () => (await findCount(page)) === "1/1", { message: "the count to read 1/1" });
});

test("highlights: every visible match is in periplus-find, exactly the current one in periplus-find-current", async () => {
  const page = await env().open("/find.html");
  await search(page, "needle", "1/3");
  const h = await highlights(page);
  expect(h).toEqual({ all: 3, current: 1, currentText: "needle" });
});

test("Enter closes the bar, keeps highlights, and selects and scrolls to the match", async () => {
  const page = await env().open("/find.html");
  await search(page, "needle", "1/3");
  await page.keyboard.press("Enter");
  await waitForMode(page, "normal");
  expect(await findCount(page)).not.toBe("1/3"); // the bar is gone
  expect((await highlights(page)).all).toBe(3);
  expect(await waitSelected(page, "0")).toMatchObject({ text: "needle" });
});

test("Enter on a match below the fold scrolls it into view, and a match inside a link focuses the link", async () => {
  const page = await env().open("/find.html");
  await search(page, "linkword", "1/1");
  await page.keyboard.press("Enter");
  await waitForMode(page, "normal");
  await until(async () => (await selected(page)).inView, { message: "the match to scroll into view" });
  expect((await selected(page)).text).toBe("linkword");
  expect((await scrollOf(page)).top).toBeGreaterThan(0);
  await until(() => page.evaluate(() => document.activeElement?.id === "target-link"), { message: "the link to be focused" });
  expect((await highlights(page)).all).toBe(1);
});

test("n from a match in a link to one in plain text unfocuses the link, so Enter does not follow it", async () => {
  const page = await env().open("/find.html");
  await page.evaluate(() => {
    document.body.innerHTML = '<p data-m="0"><a href="#followed">needle</a></p><p data-m="1">needle</p>';
  });
  await search(page, "needle", "1/2");
  await page.keyboard.press("Enter");
  await waitForMode(page, "normal");
  await until(() => page.evaluate(() => document.activeElement?.localName === "a"), { message: "the link to be focused" });
  await keys(page, "n");
  await waitSelected(page, "1");
  await page.keyboard.press("Enter");
  expect(await page.evaluate(() => [document.activeElement?.localName, location.hash])).toEqual(["body", ""]);
});

test("Escape closes the bar and clears both highlights", async () => {
  const page = await env().open("/find.html");
  await search(page, "needle", "1/3");
  await page.keyboard.press("Escape");
  await waitForMode(page, "normal");
  await until(async () => {
    const h = await highlights(page);
    return h.all === 0 && h.current === 0;
  }, { message: "highlights to clear" });
  // Keys are back in normal mode.
  await keys(page, "j");
  await until(async () => (await scrollOf(page)).top > 0, { message: "j to scroll after closing the bar" });
});

test("n and N move between matches with wrap-around, selecting and scrolling to each", async () => {
  const page = await env().open("/find.html");
  await search(page, "needle", "1/3");
  await page.keyboard.press("Enter");
  await waitForMode(page, "normal");
  await waitSelected(page, "0");

  for (const [key, expected] of [
    ["n", "1"],
    ["n", "2"],
    ["n", "0"],
    ["N", "2"],
    ["N", "1"],
    ["N", "0"],
  ] as const) {
    await keys(page, key);
    expect(await waitSelected(page, expected)).toMatchObject({ text: "needle" });
    const h = await highlights(page);
    expect(h.all).toBe(3);
    expect(h.current).toBe(1);
  }
});

test("n highlights a match in an editor without focusing it, so the next n cannot overwrite it", async () => {
  const page = await env().open("/find.html");
  await page.evaluate(() => {
    document.body.innerHTML =
      '<p data-m="0">needle</p><div id="editor" contenteditable>needle</div><p data-m="1">needle</p>';
  });
  await search(page, "needle", "1/3");
  await page.keyboard.press("Enter");
  await waitForMode(page, "normal");
  await keys(page, "n");
  await until(
    () =>
      page.evaluate(() => {
        const current = [...(CSS.highlights.get("periplus-find-current") ?? [])][0];
        return current instanceof Range && current.startContainer.parentElement?.id === "editor";
      }),
    { message: "the editor's match to be current" },
  );
  await keys(page, "n");
  await waitSelected(page, "1");
  expect(await page.locator("#editor").textContent()).toBe("needle");
});

test("in normal mode after a search, Escape reaches the page and clears the highlights", async () => {
  const page = await env().open("/find.html");
  await search(page, "needle", "1/3");
  await page.keyboard.press("Enter");
  await waitForMode(page, "normal");
  await page.evaluate(() => {
    window.__keys.length = 0;
  });
  await page.keyboard.press("Escape");
  await until(async () => (await highlights(page)).all === 0, { message: "Escape to clear the highlights" });
  expect((await pageKeys(page)).filter((k) => k.key === "Escape")).toEqual([{ key: "Escape", prevented: false }]);
});

test("n finds matches in content that replaced the searched page", async () => {
  const page = await env().open("/find.html");
  await search(page, "needle", "1/3");
  await page.keyboard.press("Enter");
  await waitForMode(page, "normal");
  await page.evaluate(() => {
    document.body.innerHTML = '<p data-m="a">needle</p><p data-m="b">needle</p>';
  });
  await keys(page, "n");
  await waitSelected(page, "a");
  await keys(page, "n");
  await waitSelected(page, "b");
  expect((await highlights(page)).all).toBe(2);
});

test("the page's own listeners receive nothing while typing in the bar", async () => {
  const page = await env().open("/find.html");

  // Control: the logger sees every event type when typing in a page field.
  await page.locator("#page-input").focus();
  await page.keyboard.type("x");
  const types = await until(
    async () => {
      const seen = new Set((await page.evaluate(() => window.__events)).map((e) => e.split(":")[2]));
      return ["keydown", "keyup", "keypress", "beforeinput", "input"].every((t) => seen.has(t)) && seen;
    },
    { message: "the control to log all five event types" },
  );
  expect(types.size).toBe(5);
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.__events.length = 0;
  });

  await openFind(page);
  // Capital (Shift), space, and Backspace included.
  await keys(page, "Zeb");
  await page.keyboard.press("Backspace");
  await keys(page, "ra");
  await until(async () => (await findCount(page)) === "No matches", { message: "the query Zera to have no matches" });
  await keys(page, " q");
  await page.keyboard.press("Escape");
  await waitForMode(page, "normal");
  await Bun.sleep(300);
  expect(await page.evaluate(() => window.__events)).toEqual([]);
});

test("pausing with the bar open closes it and clears the highlights; resuming brings keys back", async () => {
  const page = await env().open("/find.html");
  await search(page, "needle", "1/3");
  const worker = await env().worker();
  const togglePause = () =>
    worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (tab?.id === undefined) throw new Error("no active tab");
      await chrome.tabs.sendMessage(tab.id, { kind: "togglePause" }, { frameId: 0 });
    });
  await togglePause();
  await waitForMode(page, "paused");
  expect(await findCount(page)).toBeNull();
  expect((await highlights(page)).all).toBe(0);
  await togglePause();
  await waitForMode(page, "normal");
  await keys(page, "j");
  await until(async () => (await scrollOf(page)).top > 0, { message: "j to scroll after resuming" });
});

test("typing / in a page text field types a slash and does not open the bar", async () => {
  const page = await env().open("/find.html");
  await page.locator("#page-input").focus();
  await page.keyboard.type("a/b");
  expect(await page.locator("#page-input").inputValue()).toBe("a/b");
  await Bun.sleep(300);
  expect(await modeOf(page)).toBe("normal");
  expect(await findCount(page)).toBeNull();
});

test("/needle typed in one go on a fresh page becomes the query", async () => {
  const page = await env().open("/find.html");
  for (let round = 0; round < 3; round++) {
    if (round > 0) {
      await page.reload();
      await waitForMode(page, "normal");
    }
    await page.keyboard.type("/needle");
    await waitForMode(page, "find");
    await until(async () => (await findCount(page)) === "1/3", { message: "the count to read 1/3" });
    expect(await barValue(page)).toBe("needle");
    expect((await highlights(page)).all).toBe(3);
  }
});
