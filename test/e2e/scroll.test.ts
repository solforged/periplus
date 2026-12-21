import { expect, test } from "bun:test";
import { keys, scrollOf, settled, until } from "./harness";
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
  await until(async () => (await scrollOf(page)).top === 0, { message: "gg to return to the top" });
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
