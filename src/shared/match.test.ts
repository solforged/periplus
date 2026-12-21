import { expect, test } from "bun:test";
import { matchPatternRegExp } from "./match";

test.each([
  ["https://muse.ai/*", "https://muse.ai/v/abc?x=1", true],
  ["https://muse.ai/*", "https://muse.ai:8443/", true],
  ["https://muse.ai/*", "https://muse.ai.evil.com/", false],
  ["https://muse.ai/*", "https://evil.com/?u=https://muse.ai/", false],
  ["https://muse.ai/*", "http://muse.ai/", false],
  ["https://*.proton.me/*", "https://account.proton.me/login", true],
  ["https://*.proton.me/*", "https://proton.me/", true],
  ["https://*.proton.me/*", "https://notproton.me/", false],
  ["*://excluded.localhost/*", "http://excluded.localhost:5173/a", true],
])("%s vs %s -> %p", (pattern, url, expected) => {
  expect(matchPatternRegExp(pattern).test(url)).toBe(expected);
});
