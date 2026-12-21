// What is compared, and how each subject's link hints can be observed from the page.
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ensureExtension, STORE_EXTENSIONS } from "./extensions";

export interface MarkerSpec {
  /** CSS selector (document scope) of the element that holds the hint markers. */
  host: string;
  /** True when the markers live in the host's shadow root (open or closed) rather than its children. */
  shadow: boolean;
  /** Selector for one hint marker, scoped to the host (or its shadow root). */
  selector: string;
}

export interface HintObservation {
  /**
   * JS expression, evaluated in the page's main world, that is true exactly while hints are showing.
   * `cold` is used on the first `f` after load, `warm` on the next one (null = no reliable signal).
   */
  cold: string;
  warm: string | null;
  markers: MarkerSpec;
  /** How the predicate works, printed with the results. */
  how: string;
  /** Why warm is missing, when it is. */
  warmNote?: string;
}

export interface Prepared {
  dir: string | null;
  version: string;
  manifestVersion: number | null;
}

export interface Subject {
  name: string;
  /** Directory of the unpacked extension (null: none) and its version, fetching the store build if needed. */
  prepare(): Promise<Prepared>;
  hints: HintObservation | null;
}

const RELEASE = resolve(import.meta.dir, "..", "..", ".cache", "bench-build");

async function store(name: string) {
  const spec = STORE_EXTENSIONS.find((e) => e.name === name);
  if (!spec) throw new Error(`unknown store extension ${name}`);
  const { dir, version, manifestVersion } = await ensureExtension(spec);
  return { dir, version, manifestVersion };
}

export const SUBJECTS: Subject[] = [
  { name: "none", prepare: async () => ({ dir: null, version: "-", manifestVersion: null }), hints: null },
  {
    name: "vimiumlike",
    async prepare() {
      const manifest = join(RELEASE, "manifest.json");
      if (!(await stat(manifest).catch(() => null))) throw new Error("no release build; run `bun scripts/build.ts --bench`");
      const { version, manifest_version } = await Bun.file(manifest).json();
      return { dir: RELEASE, version: `${version} (release build)`, manifestVersion: manifest_version };
    },
    hints: {
      cold: "document.querySelector('vimiumlike-overlay')?.matches(':popover-open') === true",
      warm: "document.querySelector('vimiumlike-overlay')?.matches(':popover-open') === true",
      markers: { host: "vimiumlike-overlay", shadow: true, selector: ".hint" },
      how: "<vimiumlike-overlay> is :popover-open (markers are appended in the same task that opens it)",
    },
  },
  {
    name: "vimium",
    prepare: () => store("vimium"),
    hints: {
      cold: "document.querySelector('#vimium-hint-marker-container')?.matches(':popover-open') === true",
      warm: "document.querySelector('#vimium-hint-marker-container')?.matches(':popover-open') === true",
      markers: { host: "#vimium-hint-marker-container", shadow: false, selector: ".vimiumHintMarker" },
      how: "#vimium-hint-marker-container is :popover-open (markers are appended before showPopover in renderHints)",
    },
  },
  {
    name: "surfingkeys",
    prepare: () => store("surfingkeys"),
    hints: {
      cold: "document.querySelector('.surfingkeys_hints_host')?.shadowRoot?.querySelector('section[mode] > div') != null",
      warm: "document.querySelector('.surfingkeys_hints_host')?.shadowRoot?.querySelector('section[mode] > div') != null",
      markers: { host: ".surfingkeys_hints_host", shadow: true, selector: "section[mode] > div" },
      how: ".surfingkeys_hints_host (open shadow root) contains a hint <div> under its <section mode=...> holder",
    },
  },
  {
    name: "vimium-c",
    prepare: () => store("vimium-c"),
    hints: {
      cold: "(document.documentElement.querySelector(':scope > div')?.style.display ?? 'none') !== 'none'",
      warm: null,
      markers: { host: ":root > div", shadow: true, selector: ".LH" },
      how: "its UI host <div> (closed shadow root) is under <html> and not display: none; it is inserted hidden, with the hints inside, and shown once its CSS arrives from the service worker",
      warmNote: "the host stays in the DOM after Escape and the closed root exposes nothing else to the page",
    },
  },
];
