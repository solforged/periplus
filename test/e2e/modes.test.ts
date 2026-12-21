import { expect, test } from "bun:test";
import { keys, modeOf, pageKeys, scrollOf, until, waitForMode } from "./harness";
import { useEnv } from "./setup";

const env = useEnv();

test("excluded hosts get no content script: no mode attribute, j does nothing", async () => {
  // Control: the same page on an ordinary host is handled.
  const control = await env().open("/scroll.html");
  await keys(control, "j");
  await until(async () => (await scrollOf(control)).top > 0, { message: "j to scroll on localhost" });

  const page = await env().open("/scroll.html", { host: "excluded.localhost", waitForScript: false });
  await Bun.sleep(500);
  expect(await modeOf(page)).toBeNull();
  await keys(page, "j");
  await until(async () => (await pageKeys(page)).some((k) => k.key === "j"), { message: "the page to see j" });
  await Bun.sleep(300);
  expect((await scrollOf(page)).top).toBe(0);
  expect(await modeOf(page)).toBeNull();
});

test("insert mode: i passes keys to the page until Escape", async () => {
  const page = await env().open("/scroll.html");
  await keys(page, "i");
  await waitForMode(page, "insert");
  await keys(page, "j");
  await until(async () => (await pageKeys(page)).some((k) => k.key === "j"), { message: "the page to see j in insert mode" });
  await Bun.sleep(300);
  expect((await scrollOf(page)).top).toBe(0);

  await page.keyboard.press("Escape");
  await waitForMode(page, "normal");
  await keys(page, "j");
  await until(async () => (await scrollOf(page)).top > 0, { message: "j to scroll after Escape" });
});
