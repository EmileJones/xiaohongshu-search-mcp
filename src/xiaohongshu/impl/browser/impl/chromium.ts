import { existsSync } from "node:fs";
import { delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, BrowserContextOptions } from "playwright";
import { chromium } from "playwright-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";
import { XiaohongshuError } from "../../../error/index.js";

// Every browser starts here, so the plugin applies to each context and page later created
// from it. Stealth defaults navigator.languages to en-US,en, which would contradict the
// context locale, so both are kept on the same languages.
const languages = ["zh-CN", "zh"];

chromium.use(StealthPlugin());
chromium.plugins.setDependencyDefaults("stealth/evasions/navigator.languages", { languages });
chromium.plugins.setDependencyDefaults("stealth/evasions/user-agent-override", { locale: languages.join(",") });

export const contextOptions: BrowserContextOptions = {
  locale: languages[0],
  viewport: { width: 1280, height: 900 },
  screen: { width: 1920, height: 1080 },
};

function chromiumEnv(headed: boolean): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (process.platform !== "linux") return env;
  if (process.arch === "x64" || process.arch === "arm64") {
    const multiarch = { x64: "x86_64-linux-gnu", arm64: "aarch64-linux-gnu" };
    const localLibs = fileURLToPath(new URL(`../../../../../.chromium-libs/usr/lib/${multiarch[process.arch]}/`, import.meta.url));
    if (existsSync(localLibs)) {
      env.LD_LIBRARY_PATH = [localLibs, env.LD_LIBRARY_PATH].filter(Boolean).join(delimiter);
    }
  }
  if (headed && !env.DISPLAY && !env.WAYLAND_DISPLAY && existsSync("/mnt/wslg") && existsSync("/tmp/.X11-unix/X0")) {
    env.DISPLAY = ":0";
  }
  return env;
}

export async function launchChromium(headed: boolean): Promise<Browser> {
  try {
    return await chromium.launch({ channel: "chromium", headless: !headed, env: chromiumEnv(headed) });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "";
    if (/executable doesn't exist/i.test(detail)) {
      throw new XiaohongshuError("internal_error", "Chromium 未安装。请运行 npm run browser:install。");
    }
    if (/error while loading shared libraries|host system is missing dependencies/i.test(detail)) {
      throw new XiaohongshuError("internal_error", "Chromium 缺少系统依赖。请运行 npx playwright install-deps chromium。");
    }
    if (/missing x server|headed browser without having a xserver|\$DISPLAY/i.test(detail)) {
      throw new XiaohongshuError("internal_error", "浏览器窗口需要图形桌面。也可运行 npm run login:qrcode:image。");
    }
    throw new XiaohongshuError("internal_error", "Chromium 启动失败。请检查浏览器安装和系统依赖。");
  }
}
