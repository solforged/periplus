// Loads the unpacked dist-test/ build into Brave (throwaway profile, headless) and serves the fixtures.
// Test-build hooks used here: <periplus-overlay> with an open shadow root, [data-periplus-hint="<label>"]
// markers, and the data-periplus-mode attribute on <html> (normal | insert | paused | hints).
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type BrowserContext, type Page, type Worker } from "playwright-core";
import { serveFixtures, type FixtureServer, type Host } from "./server";

export type { Host } from "./server";

export const BRAVE_PATH = process.env.BRAVE_PATH ?? "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
/** The extension under test; E2E_EXTENSION points at another unpacked build (for example a fake). */
export const EXTENSION_DIR = resolve(process.env.E2E_EXTENSION ?? join(import.meta.dir, "..", "..", "dist-test"));
const HEADED = process.env.E2E_HEADED === "1";

declare global {
  interface Window {
    /** Appended to by the fixtures' keylog.js: every keydown the page itself receives. */
    __keys: { key: string; prevented: boolean }[];
    /** Appended to by page-first.html: the key of every keyup the page itself receives. */
    __ups: string[];
    /** Appended to by eventlog.js: keyboard/input events the page's window and document listeners received. */
    __events: string[];
    /** Appended to by fixtures: ids of elements whose click handler ran. */
    __clicks: string[];
    /** Closed-shadow-root fixture inputs, kept so the test can focus them. */
    __closedInputs: Record<string, HTMLInputElement>;
  }
}

export interface LaunchOptions {
  /** Unpacked extension directory; null launches the browser with no extension. */
  extension: string | null;
  /** HTML served from memory at the given URL paths, next to the fixtures. */
  generated?: Record<string, string>;
  /** Viewport emulation; Playwright's default (1280x720) when omitted. */
  viewport?: { width: number; height: number };
}

/** A throwaway browser plus the fixture server. */
export interface Session {
  context: BrowserContext;
  server: FixtureServer;
  url(path: string, host?: Host): string;
  /** Closes every tab but the initial about:blank one, so the window survives (extensions may open their own tabs). */
  closePages(): Promise<void>;
  close(): Promise<void>;
}

export interface Env extends Session {
  extensionId: string;
  /** Opens `path` in a new tab. Waits for the content script unless `waitForScript` is false (excluded hosts). */
  open(path: string, options?: { host?: Host; waitForScript?: boolean }): Promise<Page>;
  /** The extension's live service worker (woken if it went idle). */
  worker(): Promise<Worker>;
  /** The focused window's active tab, as the browser sees it. */
  activeTab(): Promise<{ url: string; title: string }>;
}

/** Launches Brave headless with a fresh temp profile, optionally with one unpacked extension. */
export async function launchSession({ extension, generated = {}, viewport }: LaunchOptions): Promise<Session> {
  if (extension !== null) {
    await stat(join(extension, "manifest.json")).catch(() => {
      throw new Error(`No extension at ${extension}. Run \`bun run build:test\` first.`);
    });
  }
  const server = serveFixtures(generated);
  const profile = await mkdtemp(join(tmpdir(), "periplus-e2e-"));
  let context: BrowserContext | undefined;
  const dispose = async (): Promise<void> => {
    await context?.close().catch(() => {});
    await server.stop();
    await rm(profile, { recursive: true, force: true });
  };
  try {
    const ctx = await chromium.launchPersistentContext(profile, {
      executablePath: BRAVE_PATH,
      headless: !HEADED,
      ...(viewport ? { viewport } : {}),
      // Playwright passes --disable-extensions by default; keep it when there is no extension.
      ...(extension === null ? {} : { ignoreDefaultArgs: ["--disable-extensions"] }),
      args: [
        ...(extension === null ? [] : [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]),
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-search-engine-choice-screen",
        "--disable-component-update",
        "--disable-brave-update",
        "--use-mock-keychain",
        "--password-store=basic",
      ],
    });
    context = ctx;
    ctx.setDefaultTimeout(10_000);
    const base = ctx.pages()[0] ?? (await ctx.newPage());
    return {
      context: ctx,
      server,
      url: server.url,
      async closePages() {
        await Promise.all(ctx.pages().filter((p) => p !== base).map((p) => p.close().catch(() => {})));
      },
      close: dispose,
    };
  } catch (err) {
    await dispose();
    throw err;
  }
}

/** The extension under test (dist-test/ or E2E_EXTENSION), with helpers that need its service worker. */
export async function launch(generated: Record<string, string> = {}): Promise<Env> {
  const session = await launchSession({ extension: EXTENSION_DIR, generated });
  try {
    const ctx = session.context;
    const isOurs = (w: Worker): boolean => /^chrome-extension:\/\/\w+\/background-\w+\.js$/.test(w.url());
    const sw = ctx.serviceWorkers().find(isOurs) ?? (await ctx.waitForEvent("serviceworker", { predicate: isOurs, timeout: 15_000 }));
    const extensionId = new URL(sw.url()).host;

    const worker = async (): Promise<Worker> => {
      const live = ctx.serviceWorkers().find(isOurs);
      if (live) return live;
      // Idle workers are shut down; any message from an extension page starts it again.
      const waker = await ctx.newPage();
      try {
        const started = ctx.waitForEvent("serviceworker", { predicate: isOurs, timeout: 10_000 });
        await waker.goto(`chrome-extension://${extensionId}/manifest.json`);
        await waker.evaluate(() => chrome.runtime.sendMessage({}).catch(() => undefined));
        return await started;
      } finally {
        await waker.close();
      }
    };

    return {
      ...session,
      extensionId,
      async open(path, { host = "localhost", waitForScript = true } = {}) {
        const page = await ctx.newPage();
        await page.goto(session.url(path, host));
        if (waitForScript) await waitForMode(page, "normal");
        return page;
      },
      worker,
      async activeTab() {
        const w = await worker();
        return w.evaluate(async () => {
          const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          return { url: tab?.url ?? "", title: tab?.title ?? "" };
        });
      },
    };
  } catch (err) {
    await session.close();
    throw err;
  }
}

// ---------- waiting ----------

/** Polls `fn` until it returns a truthy value (returned). Throws with `message` and the last value on timeout. */
export async function until<T>(
  fn: () => Promise<T | false | null | undefined> | T | false | null | undefined,
  { timeout = 5000, interval = 25, message = "condition" }: { timeout?: number; interval?: number; message?: string } = {},
): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeout} ms waiting for ${message}`);
    await Bun.sleep(interval);
  }
}

/** Waits for <html data-periplus-mode>; any mode, or the given one. */
export async function waitForMode(page: Page, mode?: string): Promise<void> {
  await page.waitForFunction(
    (wanted) => {
      const current = document.documentElement.getAttribute("data-periplus-mode");
      return wanted ? current === wanted : current !== null;
    },
    mode,
    { polling: 25, timeout: 10_000 },
  );
}

export const modeOf = (page: Page): Promise<string | null> => page.evaluate(() => document.documentElement.getAttribute("data-periplus-mode"));

// ---------- keys ----------

/** Capital letters and "?" are typed the way a person types them: with Shift held. */
const chord = (ch: string): string => (/^[A-Z?]$/.test(ch) ? `Shift+${ch}` : ch);

/** Real, trusted key presses, one per character ("gg", "F"). Use page.keyboard.press for named keys. */
export async function keys(page: Page, text: string): Promise<void> {
  for (const ch of text) await page.keyboard.press(chord(ch));
}

/** The keydown events the page's own listener saw (fixtures load /keylog.js). */
export const pageKeys = (page: Page): Promise<{ key: string; prevented: boolean }[]> => page.evaluate(() => window.__keys);

export const clicks = (page: Page): Promise<string[]> => page.evaluate(() => window.__clicks);

// ---------- scrolling ----------

export interface ScrollState {
  top: number;
  /** Largest reachable scrollTop. */
  max: number;
  /** Visible height of the scroller. */
  client: number;
}

/** Scroll state of the page, or of the element matching `selector`. */
export function scrollOf(page: Page, selector?: string): Promise<ScrollState> {
  return page.evaluate((sel) => {
    const el = sel ? document.querySelector(sel) : document.scrollingElement;
    if (!el) throw new Error(`no scroller: ${sel}`);
    return { top: el.scrollTop, max: el.scrollHeight - el.clientHeight, client: el.clientHeight };
  }, selector);
}

/** Waits until the scroll position has stopped moving, then returns it. Fails if it never stops. */
export async function settled(page: Page, selector?: string): Promise<ScrollState> {
  await page.evaluate(async (sel) => {
    const el = sel ? document.querySelector(sel) : document.scrollingElement;
    if (!el) throw new Error(`no scroller: ${sel}`);
    let last = el.scrollTop;
    let stable = 0;
    const deadline = performance.now() + 4000;
    while (stable < 8) {
      if (performance.now() > deadline) throw new Error("the page keeps scrolling");
      const tick = Promise.withResolvers<void>();
      setTimeout(tick.resolve, 20);
      await tick.promise;
      if (el.scrollTop === last) stable++;
      else {
        stable = 0;
        last = el.scrollTop;
      }
    }
  }, selector);
  return scrollOf(page, selector);
}

// ---------- hints ----------

/** Labels of the hint markers a person could see right now, in DOM order. */
export function visibleHints(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const root = document.querySelector("periplus-overlay")?.shadowRoot;
    if (!root) return [];
    return [...root.querySelectorAll("[data-periplus-hint]")]
      .filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
      .map((el) => el.getAttribute("data-periplus-hint") ?? "");
  });
}

/** Waits for at least one visible hint (or exactly `count`), then returns the labels. */
export async function waitForHints(page: Page, count?: number): Promise<string[]> {
  try {
    return await until(
      async () => {
        const labels = await visibleHints(page);
        return (count === undefined ? labels.length > 0 : labels.length === count) && labels;
      },
      { message: `${count ?? "some"} visible hints` },
    );
  } catch (err) {
    throw new Error(`${(err as Error).message}; visible hints now: ${JSON.stringify(await visibleHints(page))}`);
  }
}

export async function waitForNoHints(page: Page): Promise<void> {
  await until(async () => (await visibleHints(page)).length === 0, { message: "hints to disappear" });
}

/** Types a hint label the way a person would (labels are lowercase hint characters). */
export const typeLabel = (page: Page, label: string): Promise<void> => keys(page, label.toLowerCase());
