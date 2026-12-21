// Builds the unpacked extension: bun scripts/build.ts [--test | --bench]
// --test writes dist-test/ with open shadow roots, data-vl-* hooks, and an extra excluded host.
// --bench writes the release build to .cache/bench-build/, leaving a dist/ loaded in a browser alone.
import { mkdir, rm, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../src/config";
import { matchPatternRegExp } from "../src/shared/match";
import pkg from "../package.json";

const test = process.argv.includes("--test");
const root = join(import.meta.dir, "..");
const out = join(root, test ? "dist-test" : process.argv.includes("--bench") ? ".cache/bench-build" : "dist");

const SITES = ["http://*/*", "https://*/*"];

for (const { match } of config.pageFirst) matchPatternRegExp(match); // a typo would otherwise throw on every page

const manifest = {
  manifest_version: 3,
  name: test ? "vimiumlike (test)" : "vimiumlike",
  version: pkg.version,
  description: "Small, fast keyboard navigation.",
  minimum_chrome_version: "127",
  permissions: ["scripting", "tabs", "search", "webNavigation"],
  optional_permissions: ["history", "bookmarks", "sessions"],
  host_permissions: SITES,
  background: { service_worker: "background.js" },
  content_scripts: [
    {
      matches: SITES,
      exclude_matches: [...config.excludeMatches, ...(test ? ["http://excluded.localhost/*"] : [])],
      js: ["content.js"],
      run_at: "document_start",
      all_frames: false,
    },
  ],
  action: { default_title: "vimiumlike", default_popup: "popup.html" },
  commands: {
    _execute_action: { suggested_key: { default: "Alt+Shift+O" }, description: "Open the omnibar" },
    "toggle-pause": { suggested_key: { default: "Alt+Shift+P" }, description: "Pause or resume keys on this tab" },
    "focus-page": {
      suggested_key: { default: "Alt+Shift+K" },
      description: "Take focus back from an iframe or text field",
    },
  },
};

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const result = await Bun.build({
  entrypoints: ["content", "frame", "background", "popup"].map((name) => join(root, "src", name, "main.ts")),
  outdir: out,
  naming: "[dir].js",
  root: join(root, "src"),
  target: "browser",
  format: "iife",
  minify: !test,
  sourcemap: test ? "inline" : "none",
  define: { __TEST__: String(test), __BUILD_ID__: JSON.stringify(Date.now().toString(36)) },
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

await Bun.write(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
for (const file of ["popup/popup.html", "popup/popup.css", "content/find.css"])
  await copyFile(join(root, "src", file), join(out, file.slice(file.indexOf("/") + 1)));

for (const output of result.outputs) console.log(`${output.path.slice(root.length + 1)}  ${output.size} B`);
