import { setTimeout as delay } from "node:timers/promises";
import { errors, type Locator, type Page } from "playwright";
import { contextOptions, launchChromium } from "../browser/impl/chromium.js";
import { classifyAccess, openExplore } from "../utils/browser-page.js";
import { loginDialogSelector } from "../constant/site.js";
import { BrowserSession } from "../browser/impl/session.js";
import { saveVerifiedState, type StorageState } from "../browser/impl/storage-state.js";
import type { AppConfig } from "../../../config.js";
import { XiaohongshuError } from "../../error/index.js";
import { observeAccount } from "./account.js";
import { checkLogin } from "./login-status.js";
import { watchQrCode } from "./qrcode.js";

export type LoginMode = "ui" | "qrcode" | "qrcode-image";

async function clickVisible(locator: Locator): Promise<boolean> {
  const visible = locator.filter({ visible: true }).first();
  if (!await visible.isVisible()) return false;
  try {
    await visible.click({ timeout: 1_500 });
    return true;
  } catch (error) {
    if (error instanceof errors.TimeoutError) return false;
    throw error;
  }
}

async function waitForScan(
  page: Page, deadline: number, signal: AbortSignal, publish?: (modal: Locator) => Promise<void>,
): Promise<StorageState> {
  const account = observeAccount(page);
  const modal = page.locator(loginDialogSelector).filter({ hasText: /扫码|二维码/, visible: true }).first();
  let refreshClicked = false;
  let openedLogin = false;
  try {
    const status = await openExplore(page, Math.min(deadline, Date.now() + 45_000));
    for (;;) {
      signal.throwIfAborted();
      await classifyAccess(page, status, { allowLoginDialog: true });
      const observed = account.current();
      if (observed?.status === "authenticated") {
        await delay(1_500, undefined, { signal });
        return await page.context().storageState({ indexedDB: true });
      }
      if (observed && observed.status !== "guest" && observed.status !== "unknown") {
        throw new XiaohongshuError(observed.status, observed.message);
      }

      if (publish) {
        if (await modal.isVisible()) {
          const expired = await modal.getByText(/二维码已失效|二维码已过期/).first().isVisible();
          if (expired) {
            refreshClicked ||= await clickVisible(modal.getByText("点击刷新", { exact: true }));
          } else {
            refreshClicked = false;
            await publish(modal);
          }
        } else if (!openedLogin) {
          openedLogin = await clickVisible(page.locator("button#login-btn"));
        }
      }
      await delay(500, undefined, { signal });
    }
  } finally {
    account.stop();
  }
}

async function captureSnapshot(
  mode: LoginMode, profileDir: string, deadline: number, signal: AbortSignal,
  write: (message: string) => void,
): Promise<StorageState> {
  const qr = mode === "ui" ? undefined : watchQrCode(mode, profileDir, write);
  const browser = await launchChromium(mode === "ui");
  const stop = () => { void browser.close().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    signal.throwIfAborted();
    const context = await browser.newContext(contextOptions);
    const page = await context.newPage();
    if (mode === "ui") write("请在弹出的小红书网页登录并在手机上确认。");
    return await waitForScan(page, deadline, signal, qr?.publish);
  } finally {
    signal.removeEventListener("abort", stop);
    try {
      await browser.close();
    } finally {
      await qr?.close();
    }
  }
}

async function verifySnapshot(path: string, headed: boolean, deadline: number, signal: AbortSignal): Promise<void> {
  const session = await BrowserSession.launch(path, headed);
  const stop = () => { void session.close().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    signal.throwIfAborted();
    const page = await session.createPage(await session.refresh());
    const result = await checkLogin(page, Math.min(deadline, Date.now() + 45_000));
    signal.throwIfAborted();
    if (result.status !== "authenticated") {
      const code = result.status === "unknown" || result.status === "guest" ? "unknown_access_state" : result.status;
      throw new XiaohongshuError(code, `新浏览器未能复验登录，原有快照已保留。${result.message}`);
    }
  } finally {
    signal.removeEventListener("abort", stop);
    await session.close();
  }
}

export async function runLogin(
  mode: LoginMode, config: Pick<AppConfig, "browser" | "login">, write: (message: string) => void = console.log,
): Promise<void> {
  const controller = new AbortController();
  const cancel = () => controller.abort(new XiaohongshuError("internal_error", "登录已取消，原有快照已保留。"));
  const deadline = Date.now() + config.login.timeoutMs;
  const timer = setTimeout(() => {
    controller.abort(new XiaohongshuError("timeout", "等待小红书扫码确认或复验超时，原有快照已保留。"));
  }, config.login.timeoutMs);
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);

  const { signal } = controller;
  const { profileDir, storageStatePath } = config.browser;
  try {
    const state = await captureSnapshot(mode, profileDir, deadline, signal, write);
    await saveVerifiedState(storageStatePath, state,
      path => verifySnapshot(path, mode === "ui", deadline, signal), signal);
    write(`STORAGE_STATE_PATH=${storageStatePath}`);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof errors.TimeoutError) {
      throw new XiaohongshuError("timeout", "等待小红书登录页面超时，原有快照已保留。");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}
