import { getConfig } from "../config.js";
import { mapError, openManualBrowser } from "../xiaohongshu/index.js";

export async function runManualTest(): Promise<void> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const config = getConfig();
    await openManualBrowser(
      config.browser.storageStatePath, config.pageCache.taskTimeoutSeconds * 1000, controller.signal,
    );
  } catch (error) {
    process.stderr.write(`${mapError(error).message}\n`);
    process.exitCode = 1;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
