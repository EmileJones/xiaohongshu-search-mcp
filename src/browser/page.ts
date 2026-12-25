import { errors, type Page } from "playwright";
import { XiaohongshuError } from "../xiaohongshu/error.js";
import { remainingTime } from "./deadline.js";

export const xiaohongshuOrigin = "https://www.xiaohongshu.com";
export const loginDialogSelector = ".login-container, #login-container";
export type AccessCode = "login_required" | "verification_required" | "access_restricted" | "rate_limited";

const accessMessages: Record<AccessCode, string> = {
  login_required: "小红书要求登录后继续访问。",
  verification_required: "小红书要求在网页上完成安全验证。",
  access_restricted: "小红书网页显示安全限制，本次内容不可用。",
  rate_limited: "小红书限制了访问频率。",
};

export function accessError(code: AccessCode): XiaohongshuError {
  return new XiaohongshuError(code, accessMessages[code]);
}

export function accessStatus(status?: number): AccessCode | undefined {
  switch (status) {
    case 401: return "login_required";
    case 403: return "access_restricted";
    case 429: return "rate_limited";
  }
}

export async function classifyAccess(
  page: Page, status?: number, options: { allowLoginDialog?: boolean } = {},
): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const previous = page.url();
    try {
      return await checkAccess(page, status, options.allowLoginDialog ?? false);
    } catch (error) {
      if (error instanceof XiaohongshuError || page.isClosed() || !(error instanceof Error) ||
          !/Execution context was destroyed|Cannot find context|most likely because of a navigation/i.test(error.message)) {
        throw error;
      }
      await page.waitForURL(url => url.href !== previous, {
        waitUntil: "domcontentloaded", timeout: 500,
      }).catch(error => {
        if (!(error instanceof errors.TimeoutError)) throw error;
      });
    }
  }
  throw new XiaohongshuError("unknown_access_state", "网页在跳转中，未能确认访问状态。");
}

async function checkAccess(page: Page, status: number | undefined, allowLoginDialog: boolean): Promise<void> {
  if (page.isClosed()) throw new XiaohongshuError("internal_error", "浏览器工作页已关闭。");
  const url = new URL(page.url());
  if (url.origin !== xiaohongshuOrigin) {
    throw new XiaohongshuError("unknown_access_state", "网页跳出了小红书站点。");
  }
  if (status === 429) throw accessError("rate_limited");

  const candidate = (text: RegExp) => page.getByText(text).filter({ visible: true }).evaluateAll(elements =>
    elements.some(element => !element.closest("section.note-item, .note-content, .parent-comment, .reply-container")));
  if (/^\/captcha(?:\/|$)/.test(url.pathname) ||
      await candidate(/^(请完成安全验证|请完成验证码|滑动滑块完成验证|请进行人机验证)[。！!]?$/)) {
    throw accessError("verification_required");
  }
  if (/^\/website-login\/error(?:\/|$)/.test(url.pathname) || status === 403 ||
      await candidate(/^(安全限制|当前网络存在风险.*|访问受限)[。！!]?$/)) {
    throw accessError("access_restricted");
  }
  if (await candidate(/^(访问过于频繁|访问频繁|操作频繁|请求过于频繁)([，,。！!].*)?$/)) {
    throw accessError("rate_limited");
  }
  if (status === 401 || (!allowLoginDialog && (
    /^\/(?:website-login|login)\/?$/.test(url.pathname) ||
    await page.locator(loginDialogSelector).filter({ visible: true }).count() > 0
  ))) {
    throw accessError("login_required");
  }
}

export async function openExplore(page: Page, deadline: number): Promise<number | undefined> {
  try {
    const response = await page.goto(`${xiaohongshuOrigin}/explore`, {
      waitUntil: "domcontentloaded", timeout: remainingTime(deadline),
    });
    return response?.status();
  } catch (error) {
    // The website can redirect while the initial document is still loading.
    if (error instanceof Error && error.message.includes("net::ERR_ABORTED")) {
      await page.waitForURL(url => url.origin === xiaohongshuOrigin, {
        waitUntil: "domcontentloaded", timeout: Math.min(8_000, remainingTime(deadline)),
      }).catch(error => {
        if (!(error instanceof errors.TimeoutError)) throw error;
      });
      return undefined;
    }
    throw error;
  }
}
