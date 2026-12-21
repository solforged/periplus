// Builds the unpacked extension: bun scripts/build.ts [--test | --bench] [--settings FILE] [--out DIR]
// --settings puts a JSON file over the defaults in src/config.ts.
// --test writes dist-test/ with open shadow roots, data-vl-* hooks, and two extra sites.
// --bench writes the release build to .cache/bench-build/, leaving a dist/ loaded in a browser alone.
import { mkdir, rm, copyFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { config as defaults, type Config } from "../src/config";
import pkg from "../package.json";
import { applySettings } from "./settings";

const { values: args } = parseArgs({
  options: { test: { type: "boolean" }, bench: { type: "boolean" }, settings: { type: "string" }, out: { type: "string" } },
});
const test = args.test === true;
const root = join(import.meta.dir, "..");
const out = resolve(args.out ?? join(root, test ? "dist-test" : args.bench ? ".cache/bench-build" : "dist"));

const TEST_SETTINGS = { sites: { "http://excluded.localhost/*": "off", "http://page-first.localhost/*": { pageKeys: "d" } } };

let config: Config;
try {
  config = applySettings(defaults, args.settings === undefined ? {} : await Bun.file(args.settings).json());
  if (test) config = applySettings(config, TEST_SETTINGS);
} catch (err) {
  console.error(`vimiumlike settings: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

/** Identifies what goes into the build: the same sources and settings give the same files everywhere. */
const hash = new Bun.CryptoHasher("sha256").update(JSON.stringify([config, args.test, Bun.version]));
for (const file of [...new Bun.Glob("{src,scripts}/**/*").scanSync(root), "package.json"].sort())
  hash.update(file).update(await Bun.file(join(root, file)).bytes());
const digest = hash.digest();
const buildId = digest.toString("hex", 0, 6);
const worker = `background-${buildId}.js`;

const SITES = ["http://*/*", "https://*/*"];

const manifest = {
  manifest_version: 3,
  name: test ? "vimiumlike (test)" : "vimiumlike",
  // The browser keeps running an old service worker unless both its file name and the version change, so both
  // come from the build. scripts/install.sh puts in a version that never comes back.
  version: [0, digest.readUInt16BE(0), digest.readUInt16BE(2), digest.readUInt16BE(4)].join("."),
  version_name: `${pkg.version} (${buildId})`,
  // Any public key will do: it fixes the extension's ID, and with it the permissions and shortcuts the user has
  // set, wherever the files are. Nobody has the private key, which only packing a .crx would need.
  key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA2cu4lmBEGhRiOgWDMUDkjTbgZizcrG5/LjAwpHyevS3TByD5SQs6L+xBSZ/hq1dxXSocV831DCcr+h/vhGyu+X3C4jnc3RHNkPach4AyUTEFsBWAlxjN8mgFLrT3YJ/S+lW0UilhTn07W6qNsy/ub4E3RFwF/bjniBeIOm688tbyPpb2WLvZg4XVz/KlCMmZbXFyQF1sY68SvFFB3GkDZVqx32OdJHpJ3GCI+81Nzt80bFUsJUR2LShbwO5xneJ3FNq61Hjt4lFFTKtcN2OtpQ2KL2n0yLXjWQG7K7m6R8zYqsM8QGc3T6W1qkQTFKkWhf9LTrlj+KEwq3fWIX7MiwIDAQAB",
  description: "Small, fast keyboard navigation.",
  minimum_chrome_version: "127",
  permissions: ["scripting", "tabs", "search", "webNavigation"],
  optional_permissions: ["history", "bookmarks", "sessions"],
  host_permissions: SITES,
  background: { service_worker: worker },
  content_scripts: [
    {
      matches: SITES,
      exclude_matches: Object.keys(config.sites).filter((match) => config.sites[match] === "off"),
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
  naming: "[dir].js",
  root: join(root, "src"),
  target: "browser",
  format: "iife",
  minify: !test,
  sourcemap: test ? "inline" : "none",
  define: { __TEST__: String(test), __BUILD_ID__: JSON.stringify(buildId) },
  plugins: [
    {
      name: "settings",
      setup(build) {
        build.onLoad({ filter: /\/src\/config\.ts$/ }, () => ({
          contents: `export const config = ${JSON.stringify(config)};`,
          loader: "js",
        }));
      },
    },
  ],
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
for (const output of result.outputs) {
  const name = output.path.replace(/^\.\//, "").replace(/^background\.js$/, worker);
  await Bun.write(join(out, name), output);
  console.log(`${relative(root, join(out, name))}  ${output.size} B`);
}

for (const file of ["popup/popup.html", "popup/popup.css", "content/find.css"])
  await copyFile(join(root, "src", file), join(out, file.slice(file.indexOf("/") + 1)));
// Last: a running extension reloads itself once it sees a new manifest.
await Bun.write(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
