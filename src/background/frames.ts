// Hints in iframes. No content script runs there; `f` injects frame.js into the iframes on screen and
// reads what they return. Messages from iframes are never accepted.
import type { Effect, Embed, FrameTarget, HintMode } from "../shared/messages";

/** Iframes that have not answered by then are left out, so a hung one does not hold up the others. */
const FRAME_TIMEOUT_MS = 300;

async function run<Args extends unknown[], Result>(
  tabId: number,
  frameId: number,
  func: (...args: Args) => Result,
  args: Args,
): Promise<Awaited<Result> | undefined> {
  const target = { tabId, frameIds: [frameId] };
  const [injection] = await chrome.scripting.executeScript({ target, func, args, injectImmediately: true });
  return injection?.result;
}

/** Everything to hint in the visible iframes `embeds` of the top frame, and in visible iframes inside those. */
export async function scanFrames(tabId: number, embeds: Embed[], isExcluded: (url: string) => boolean): Promise<FrameTarget[]> {
  const frames = (await chrome.webNavigation.getAllFrames({ tabId })) ?? [];
  const { promise: deadline, resolve: giveUp } = Promise.withResolvers<FrameTarget[]>();
  setTimeout(giveUp, FRAME_TIMEOUT_MS, []);

  /** Results are in the coordinates of the viewport that contains the iframe. */
  const scanFrame = async (frameId: number, siblings: Embed[]): Promise<FrameTarget[]> => {
    const index = await run(tabId, frameId, () => {
      let i = 0;
      while (i < parent.length && parent[i] !== window) i++;
      return i;
    }, []);
    const embed = siblings.find((e) => e.index === index);
    if (!embed) return [];
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ["frame.js"], injectImmediately: true });
    const scan = await run(tabId, frameId, () => globalThis.__vimiumlike_frame?.scan(), []);
    if (!scan) return [];
    const own = scan.targets.map((target, i): FrameTarget => ({ ...target, frameId, index: i }));
    return [...own, ...(await scanChildren(frameId, scan.embeds))].map((t) => ({
      ...t,
      left: embed.x + t.left * embed.scale,
      top: embed.y + t.top * embed.scale,
      point: [embed.x + t.point[0] * embed.scale, embed.y + t.point[1] * embed.scale],
    }));
  };

  const scanChildren = async (parentId: number, visible: Embed[]): Promise<FrameTarget[]> => {
    if (visible.length === 0) return [];
    const scans = frames
      .filter((frame) => frame.parentFrameId === parentId && !isExcluded(frame.url))
      .map(({ frameId, url }) => {
        const scan = scanFrame(frameId, visible).catch((err: unknown) => {
          console.debug("iframe skipped", url, err); // gone, or a page extensions may not touch
          return [];
        });
        return Promise.race([scan, deadline]);
      });
    return (await Promise.all(scans)).flat();
  };

  return scanChildren(0, embeds);
}

/** Activates a target found by the last scan; null also if the iframe has navigated since. */
export async function activateInFrame(tabId: number, frameId: number, index: number, mode: HintMode): Promise<Effect | null> {
  const effect = await run(tabId, frameId, (i, m) => globalThis.__vimiumlike_frame?.activate(i, m), [index, mode] as [number, HintMode]);
  return effect ?? null;
}
