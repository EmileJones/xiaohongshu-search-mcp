import { contextOptions, launchChromium } from "./browser/impl/chromium.js";
import { openExplore } from "./utils/browser-page.js";
import { loadStorageState } from "./browser/impl/storage-state.js";
import { XiaohongshuError } from "../error/index.js";

export async function openManualBrowser(
  snapshotPath: string, timeoutMs: number, signal: AbortSignal,
  launch: typeof launchChromium = launchChromium,
): Promise<void> {
  if (signal.aborted) return;
  const snapshot = await loadStorageState(snapshotPath);
  if (!snapshot?.state) {
    throw new XiaohongshuError("login_required", "找不到登录快照。请先运行 npm run login 或 npm run login:qrcode:image。");
  }
  if (signal.aborted) return;

  const browser = await launch(true);
  let closing: Promise<void> | undefined;
  const close = () => closing ??= browser.close();
  const stop = () => { void close().catch(() => undefined); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (signal.aborted) return;
    const context = await browser.newContext({ ...contextOptions, storageState: snapshot.state });
    const page = await context.newPage();
    const closed = Promise.withResolvers<void>();
    page.once("close", () => closed.resolve());
    browser.once("disconnected", () => closed.resolve());
    if (page.isClosed() || !browser.isConnected() || signal.aborted) return;
    try {
      await openExplore(page, Date.now() + timeoutMs);
    } catch (error) {
      if (!signal.aborted && !page.isClosed() && browser.isConnected()) throw error;
      return;
    }
    await closed.promise;
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    signal.removeEventListener("abort", stop);
    await close();
  }
}
