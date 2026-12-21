// The omnibar is popup.html; the specs open it as an ordinary tab, which runs the same page.
import { expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { config } from "../../src/config";
import { COMMANDS } from "../../src/shared/commands";
import { until } from "./harness";
import { useEnv } from "./setup";

const env = useEnv();

const popupText = (page: Page) => page.evaluate(() => document.body.innerText);

async function openPopup(mode: string): Promise<Page> {
  const page = await env().context.newPage();
  await page.goto(`chrome-extension://${env().extensionId}/popup.html?mode=${mode}`);
  return page;
}

test("tabs mode lists the open tabs, and Enter activates the one that was typed", async () => {
  await env().open("/tab-zebra.html");
  await env().open("/tab-walrus.html");
  const popup = await openPopup("tabs");

  await until(async () => {
    const text = await popupText(popup);
    return text.includes("Zebra crossing fixture") && text.includes("Walrus colony fixture");
  }, { message: "both fixture tabs to be listed" });
  await until(() => popup.evaluate(() => document.activeElement instanceof HTMLInputElement), { message: "the input to have focus" });

  // The popup is the active tab now; typing part of another tab's title narrows to it.
  await until(async () => (await env().activeTab()).url.includes("popup.html"), { message: "the popup tab to be active" });
  await popup.keyboard.type("walrus");
  await until(async () => {
    const text = await popupText(popup);
    return text.includes("Walrus colony fixture") && !text.includes("Zebra crossing fixture");
  }, { message: "the list to narrow to the walrus tab" });
  // Activating an entry closes the popup, which can win the race against the key press's own reply.
  await popup.keyboard.press("Enter").catch((err: unknown) => {
    if (!popup.isClosed()) throw err;
  });

  await until(async () => (await env().activeTab()).title === "Walrus colony fixture", { message: "the walrus tab to become active" });
});

test("help mode lists every binding with its description", async () => {
  const popup = await openPopup("help");
  const bound = Object.entries(config.keymap);
  await until(async () => (await popupText(popup)).includes(COMMANDS.scrollDown), { message: "help rows to render" });
  const text = await popupText(popup);
  const tokens = new Set(text.split(/\s+/));
  for (const [sequence, command] of bound) {
    expect(text).toContain(COMMANDS[command]);
    expect(tokens.has(sequence)).toBe(true);
  }
});
