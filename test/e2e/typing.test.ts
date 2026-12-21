// When unsure, a key belongs to the page: nothing typed into an editor or widget may be consumed.
import { expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { keys, modeOf, pageKeys, scrollOf, until, visibleHints } from "./harness";
import { useEnv } from "./setup";

const env = useEnv();

interface Case {
  name: string;
  focus(page: Page): Promise<void>;
  /** The text the element should hold afterwards; omitted for widgets that do not render text. */
  text?(page: Page): Promise<string>;
}

const byId = (id: string) => (page: Page) => page.evaluate((i) => document.getElementById(i)?.focus(), id);

const CASES: Case[] = [
  { name: "input", focus: byId("input"), text: (p) => p.evaluate(() => (document.getElementById("input") as HTMLInputElement).value) },
  { name: "textarea", focus: byId("textarea"), text: (p) => p.evaluate(() => (document.getElementById("textarea") as HTMLTextAreaElement).value) },
  { name: "contenteditable", focus: byId("contenteditable"), text: (p) => p.evaluate(() => document.getElementById("contenteditable")?.textContent ?? "") },
  { name: "role=combobox", focus: byId("combobox") },
  { name: "role=option inside role=listbox", focus: byId("option") },
  { name: "EditContext editor", focus: byId("edit-context") },
  {
    name: "input in a closed shadow root (div host)",
    focus: (p) => p.evaluate(() => window.__closedInputs.div?.focus()),
    text: (p) => p.evaluate(() => window.__closedInputs.div?.value ?? ""),
  },
  {
    name: "input in a closed shadow root (custom element host)",
    focus: (p) => p.evaluate(() => window.__closedInputs.custom?.focus()),
    text: (p) => p.evaluate(() => window.__closedInputs.custom?.value ?? ""),
  },
];

test("control: the same keys do act when nothing is focused", async () => {
  const page = await env().open("/editors.html");
  await keys(page, "j");
  await until(async () => (await scrollOf(page)).top > 0, { message: "j to scroll with focus on the page" });
});

// Typed with Shift where a person would, so G and F are real capitals. Bindings: j scroll, G bottom, d half page, F hints.
const TYPED = "jjmfGdF";

for (const c of CASES) {
  test(`typing in ${c.name} is left to the page`, async () => {
    const page = await env().open("/editors.html");
    await c.focus(page);
    await page.evaluate(() => {
      window.__keys.length = 0;
    });
    await keys(page, TYPED);

    // Shift itself is a keydown; the typed characters are the rest.
    const seen = await until(
      async () => {
        const all = (await pageKeys(page)).filter((k) => k.key !== "Shift");
        return all.length >= TYPED.length && all;
      },
      { message: `the page to see all ${TYPED.length} keys` },
    );
    expect(seen.map((k) => k.key).join("")).toBe(TYPED);
    expect(seen.filter((k) => k.prevented)).toEqual([]);

    // Hints would need the engine to load; give it time to (wrongly) show up.
    await Bun.sleep(400);
    expect((await scrollOf(page)).top).toBe(0);
    expect(await visibleHints(page)).toEqual([]);
    expect(await modeOf(page)).toBe("normal");
    if (c.text) expect(await c.text(page)).toBe(TYPED);
  });
}
