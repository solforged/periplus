// Keys aimed at an iframe never reach the top frame's content script, which never acts on the top page for them.
import { expect, test } from "bun:test";
import type { Frame, Page } from "playwright-core";
import { keys, modeOf, scrollOf, until } from "./harness";
import { useEnv } from "./setup";

const env = useEnv();

const frameOf = (page: Page, name: string) =>
  until(() => page.frames().find((f) => f.url().includes(name)), { message: `frame ${name}` });

/** Clicks inside the frame and waits until the browser has moved keyboard focus there (it is asynchronous). */
async function focusFrame(frame: Frame, selector: string, position?: { x: number; y: number }): Promise<void> {
  await frame.locator(selector).click({ position });
  await until(() => frame.evaluate(() => document.hasFocus()), { message: "the iframe to have focus" });
}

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
