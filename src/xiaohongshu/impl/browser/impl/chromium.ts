import { existsSync } from "node:fs";
import { delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type BrowserContextOptions } from "playwright";
import { XiaohongshuError } from "../../../error/index.js";

export const contextOptions: BrowserContextOptions = {
  locale: "zh-CN",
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
