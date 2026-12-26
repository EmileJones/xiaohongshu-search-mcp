import { setTimeout as delay } from "node:timers/promises";
import { errors, type Page } from "playwright";
import { classifyAccess, openExplore } from "../utils/browser-page.js";
import { xiaohongshuOrigin } from "../constant/site.js";
import type { LoginStatus } from "../../entity/login.js";
import { XiaohongshuError } from "../../error/index.js";
import { observeAccount } from "./account.js";

export function loginCheckFailure(error: unknown): LoginStatus {
  if (error instanceof XiaohongshuError) {
    switch (error.code) {
      case "login_required":
      case "verification_required":
      case "access_restricted":
      case "rate_limited":
        return { status: error.code, message: error.message };
      default: break;
    }
  }
  return { status: "unknown", message: "在预算内未取得足以确认身份的小红书账号响应。" };
}

export async function checkLogin(page: Page, deadline: number): Promise<LoginStatus> {
  const account = observeAccount(page);
  const classify = (status?: number) => classifyAccess(page, status, { allowLoginDialog: true });
  try {
    let mainStatus: number | undefined;
    try {
      mainStatus = await openExplore(page, deadline);
    } catch (error) {
      if (!(error instanceof errors.TimeoutError) || new URL(page.url()).origin !== xiaohongshuOrigin) throw error;
    }
    const accountDeadline = Math.min(deadline, Date.now() + 12_000);
    for (;;) {
      await classify(mainStatus);
      const observed = account.current();
      if (observed) return observed;
      const remaining = accountDeadline - Date.now();
      if (remaining <= 0) {
        await classifyAccess(page, mainStatus);
        return loginCheckFailure(undefined);
      }
      await delay(Math.min(200, remaining));
    }
  } catch (error) {
    return loginCheckFailure(error);
  } finally {
    account.stop();
  }
}
