import { expect, test } from "bun:test";
import { config } from "../config";
import { buildTrie, KeyMatcher } from "./keys";

test("the shipped keymap has no shadowed bindings", () => {
  expect(() => buildTrie(config.keymap)).not.toThrow();
});

test("a binding that is a prefix of another is rejected", () => {
  expect(() => buildTrie({ g: "scrollTop", gg: "scrollBottom" })).toThrow();
  expect(() => buildTrie({ gg: "scrollBottom", g: "scrollTop" })).toThrow();
});

test("sequences complete, and a broken sequence restarts from the new key", () => {
  const m = new KeyMatcher(buildTrie({ gg: "scrollTop", gt: "tabNext", x: "tabClose" }));
  expect(m.feed("g")).toEqual({ kind: "pending", keys: "g" });
  expect(m.feed("g")).toEqual({ kind: "command", command: "scrollTop" });
  m.feed("g");
  expect(m.feed("x")).toEqual({ kind: "command", command: "tabClose" });
  m.feed("g");
  expect(m.feed("q")).toEqual({ kind: "none" });
  expect(m.isPending).toBe(false);
});
