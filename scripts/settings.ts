// Settings for a build: JSON, usually written by Nix. Everything is checked here, so that a mistake fails the
// build with its name and never reaches a page.
import type { Config, Site } from "../src/config";
import { buildTrie } from "../src/content/keys";
import { COMMANDS, type Command } from "../src/shared/commands";
import { matchPatternRegExp } from "../src/shared/match";

function fail(where: string, problem: string): never {
  throw new Error(`${where}: ${problem}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isCommand = (value: unknown): value is Command => typeof value === "string" && Object.hasOwn(COMMANDS, value);

function parseSite(value: unknown, where: string): Site {
  if (value === "off") return value;
  if (isRecord(value) && typeof value.pageKeys === "string" && Object.keys(value).length === 1) return { pageKeys: value.pageKeys };
  return fail(where, 'expected "off" or { pageKeys = "…"; }');
}

/** `defaults` with the entries of `changes` put over them; null removes one. */
function mergeEntries<Value>(
  defaults: Record<string, Value>,
  changes: unknown,
  where: string,
  parse: (value: unknown, where: string) => Value,
): Record<string, Value> {
  if (!isRecord(changes)) return fail(where, "expected an attribute set");
  const merged = new Map(Object.entries(defaults));
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) merged.delete(key);
    else merged.set(key, parse(value, `${where}.${JSON.stringify(key)}`));
  }
  return Object.fromEntries(merged);
}

/** `defaults` with `settings` applied. Throws on anything that would not work in the browser. */
export function applySettings(defaults: Config, settings: unknown): Config {
  if (!isRecord(settings)) return fail("settings", "expected an attribute set");
  const { hintChars = defaults.hintChars, scrollStep = defaults.scrollStep, sites = {}, keymap = {}, ...unknown } = settings;
  for (const name of Object.keys(unknown)) fail(name, `unknown setting; there are ${Object.keys(defaults).join(", ")}`);

  // Labels are typed without Shift, and one character alone cannot tell two hints apart.
  if (typeof hintChars !== "string" || !/^[^\sA-Z]{2,}$/.test(hintChars) || new Set(hintChars).size !== hintChars.length)
    return fail("hintChars", "expected at least two different characters, none uppercase");
  if (typeof scrollStep !== "number" || !(scrollStep > 0)) return fail("scrollStep", "expected a number above 0");

  const config: Config = {
    hintChars,
    scrollStep,
    sites: mergeEntries(defaults.sites, sites, "sites", parseSite),
    keymap: mergeEntries(defaults.keymap, keymap, "keymap", (value, where) =>
      isCommand(value) ? value : fail(where, `unknown command ${JSON.stringify(value)}; there are ${Object.keys(COMMANDS).join(", ")}`),
    ),
  };
  for (const pattern of Object.keys(config.sites)) matchPatternRegExp(pattern);
  if ("" in config.keymap) return fail("keymap", "a binding needs at least one key");
  buildTrie(config.keymap);
  return config;
}
