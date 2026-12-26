import type { Browser, BrowserContext, Page } from "playwright";
import { BrowserTab } from "../../pages/impl/browser-tab.js";
import { XiaohongshuError } from "../../../error/index.js";
import { contextOptions, launchChromium } from "./chromium.js";
import { loadStorageState } from "./storage-state.js";

export class BrowserSession {
  private context?: BrowserContext;
  private revision?: string | null;
  private version = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private closing?: Promise<void>;

  private constructor(private readonly browser: Browser, private readonly storageStatePath: string) {}

  static async launch(storageStatePath: string, headed: boolean): Promise<BrowserSession> {
    const browser = await launchChromium(headed);
    const session = new BrowserSession(browser, storageStatePath);
    try {
      await session.refresh();
      return session;
    } catch (error) {
      await session.close().catch(() => {});
      throw error;
    }
  }

  refresh(): Promise<number> {
    return this.enqueue(async () => {
      const next = await loadStorageState(this.storageStatePath, this.revision);
      if (!next) return this.version;

      const context = await this.browser.newContext({
        ...contextOptions,
        storageState: next.state,
        serviceWorkers: "block",
      });
      try {
        await context.route("**/*", route => {
          const type = route.request().resourceType();
          return type === "image" || type === "media" ? route.abort("blockedbyclient") : route.continue();
        });
      } catch (error) {
        await context.close().catch(() => {});
        throw error;
      }
      const previous = this.context;
      this.context = context;
      this.revision = next.revision;
      this.version++;
      await previous?.close({ reason: "会话快照已更新" });
      return this.version;
    });
  }

  createPage(version: number): Promise<Page> {
    return this.enqueue(async () => {
      if (version !== this.version) {
        throw new XiaohongshuError("unknown_access_state", "浏览器会话已更新，请重新调用。");
      }
      if (!this.context) throw new XiaohongshuError("internal_error", "浏览器会话不可用。");
      return await this.context.newPage();
    });
  }

  async createTab(version: number): Promise<BrowserTab> {
    return new BrowserTab(await this.createPage(version));
  }

  close(): Promise<void> {
    this.closing ??= this.queue.then(() => this.browser.close());
    return this.closing;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new XiaohongshuError("internal_error", "浏览器会话已关闭。"));
    const result = this.queue.then(task);
    this.queue = result.catch(() => {});
    return result;
  }
}
