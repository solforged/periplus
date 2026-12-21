import { expect, test } from "bun:test";
import { config } from "../config";
import { hintLabels } from "./labels";

test.each([1, 2, 14, 15, 200, 3000])("%i labels are unique and prefix-free", (count) => {
  const labels = hintLabels(count, config.hintChars);
  expect(labels).toHaveLength(count);
  expect(new Set(labels).size).toBe(count);
  const sorted = labels.toSorted();
  for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.startsWith(sorted[i - 1]!)).toBe(false);
});

test("labels stay as short as the alphabet allows", () => {
  expect(Math.max(...hintLabels(14, config.hintChars).map((l) => l.length))).toBe(1);
  expect(Math.max(...hintLabels(196, config.hintChars).map((l) => l.length))).toBe(2);
});
