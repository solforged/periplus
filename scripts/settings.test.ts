import { expect, test } from "bun:test";
import { config } from "../src/config";
import { applySettings } from "./settings";

test("entries are changed, added, and removed one by one", () => {
  const { sites, keymap, scrollStep, hintChars } = applySettings(config, {
    scrollStep: 80,
    sites: { "https://muse.ai/*": null, "https://app.hey.com/*": "off", "https://example.com/*": { pageKeys: "jk" } },
    keymap: { x: null, q: "tabClose" },
  });
  expect(scrollStep).toBe(80);
  expect(hintChars).toBe(config.hintChars);
  expect(sites).not.toHaveProperty(["https://muse.ai/*"]);
  expect(sites["https://app.hey.com/*"]).toBe("off");
  expect(sites["https://example.com/*"]).toEqual({ pageKeys: "jk" });
  expect(sites["https://accounts.google.com/*"]).toBe("off");
  expect(keymap).not.toHaveProperty("x");
  expect(keymap.q).toBe("tabClose");
  expect(keymap.j).toBe("scrollDown");
});

test("a key can become its own binding once the sequences starting with it are removed", () => {
  const keymap = { gg: null, gi: null, gT: null, gt: null, g: "scrollTop" };
  expect(applySettings(config, { keymap }).keymap.g).toBe("scrollTop");
});

test.each([
  [{ scrolStep: 80 }, "scrolStep: unknown setting"],
  [{ scrollStep: "80" }, "scrollStep"],
  [{ scrollStep: 0 }, "scrollStep"],
  [{ hintChars: "a" }, "hintChars"],
  [{ hintChars: "aab" }, "hintChars"],
  [{ hintChars: "aBc" }, "hintChars"],
  [{ sites: { "example.com": "off" } }, "example.com"],
  [{ sites: { "https://example.com/*": "on" } }, 'sites."https://example.com/*"'],
  [{ sites: { "https://example.com/*": { pageKey: "x" } } }, 'sites."https://example.com/*"'],
  [{ sites: ["https://example.com/*"] }, "sites"],
  [{ keymap: { q: "closeTab" } }, 'keymap."q": unknown command "closeTab"'],
  [{ keymap: { q: "toString" } }, "unknown command"],
  [{ keymap: { g: "scrollTop" } }, '"g"'],
  [{ keymap: { "": "help" } }, "keymap"],
  [[], "settings"],
])("%j is refused", (settings, message) => {
  expect(() => applySettings(config, settings)).toThrow(message);
});
