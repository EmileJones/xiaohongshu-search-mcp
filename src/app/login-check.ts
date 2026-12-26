import { BrowserSession } from "../browser/session.js";
import { getConfig } from "../config.js";
import { checkLogin, loginCheckFailure } from "../login/login-status.js";
import type { LoginStatus } from "../xiaohongshu/entity/login.js";

async function main(): Promise<LoginStatus> {
  const config = getConfig();
  const session = await BrowserSession.launch(config.browser.storageStatePath, config.browser.headed);
  try {
    const page = await session.createPage(await session.refresh());
    return await checkLogin(page, Date.now() + config.pageCache.taskTimeoutSeconds * 1_000);
  } finally {
    await session.close();
  }
}

export async function runLoginCheck(): Promise<void> {
  const result = await main().catch(loginCheckFailure);
  console.log(JSON.stringify(result));
  process.exitCode = result.status === "authenticated" ? 0 : 1;
}
