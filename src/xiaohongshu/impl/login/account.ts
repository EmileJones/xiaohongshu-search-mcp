import type { Page, Response } from "playwright";
import { accessError, accessStatus } from "../utils/browser-page.js";
import { xiaohongshuOrigin } from "../constant/site.js";
import type { LoginStatus } from "../../entity/login.js";

const accountPath = "/api/sns/web/v2/user/me";
const accountOrigins = new Set([xiaohongshuOrigin, "https://edith.xiaohongshu.com"]);

async function readAccount(response: Response): Promise<LoginStatus | undefined> {
  const code = accessStatus(response.status());
  if (code) return { status: code, message: accessError(code).message };
  if (!response.ok()) return undefined;
  const body = await response.json().catch(() => undefined);
  if (body?.code === -101) return { status: "guest", message: "小红书账号接口确认当前是游客会话。" };
  const userId = body?.data?.user_id;
  if (body?.code === 0 && body.data?.guest === false && typeof userId === "string" && userId.trim()) {
    return { status: "authenticated", message: "小红书账号接口已确认登录。" };
  }
  return undefined;
}

export function observeAccount(page: Page) {
  let nextResponse = 0;
  let latest: { index: number; result: LoginStatus } | undefined;
  const receive = (response: Response) => {
    const url = new URL(response.url());
    if (!accountOrigins.has(url.origin) || url.pathname !== accountPath || response.request().method() !== "GET") return;
    const index = ++nextResponse;
    void readAccount(response).then(result => {
      if (result && (!latest || index > latest.index)) latest = { index, result };
    });
  };
  page.on("response", receive);
  return {
    current: () => latest?.result,
    stop: () => page.off("response", receive),
  };
}
