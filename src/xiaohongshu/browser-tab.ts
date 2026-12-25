import type { Page } from "playwright";
import { XiaohongshuError } from "./error.js";
import { HomePage } from "./pages/home-page.js";
import type { NotePage } from "./pages/note-page.js";
import type { SearchPage } from "./pages/search-page.js";

export type CurrentPage = HomePage | SearchPage | NotePage;

export class BrowserTab {
  readonly #page: Page;
  private current?: CurrentPage;
  private queue: Promise<unknown> = Promise.resolve();
  private closing?: Promise<void>;
  private disposed = false;

  constructor(page: Page) {
    this.#page = page;
    this.current = new HomePage(this);
    page.once("close", () => {
      this.disposed = true;
      this.current = undefined;
    });
  }

  getCurrentPage(): CurrentPage | undefined {
    return this.current;
  }

  isClosed(): boolean {
    return this.disposed || this.#page.isClosed();
  }

  onClose(listener: () => void): void {
    this.#page.once("close", listener);
  }

  run<T>(caller: CurrentPage, action: (page: Page) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      this.assertCurrent(caller);
      const result = await action(this.#page);
      this.assertCurrent(caller);
      return result;
    });
  }

  transition<T, Next extends CurrentPage>(
    caller: CurrentPage,
    action: (page: Page) => Promise<T>,
    createNext: (result: T) => Next,
  ): Promise<Next> {
    return this.enqueue(async () => {
      this.assertCurrent(caller);
      this.current = undefined;
      try {
        const result = await action(this.#page);
        if (this.isClosed()) throw this.inactive();
        const next = createNext(result);
        this.current = next;
        return next;
      } catch (error) {
        await this.close().catch(() => undefined);
        throw error;
      }
    });
  }

  close(): Promise<void> {
    this.disposed = true;
    this.current = undefined;
    this.closing ??= this.#page.close();
    return this.closing;
  }

  private assertCurrent(caller: CurrentPage): void {
    if (this.isClosed() || this.current !== caller) throw this.inactive();
  }

  private inactive(): XiaohongshuError {
    return new XiaohongshuError("stale_page", "当前页面对象已失效，请重新取得活动页面。");
  }

  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const next = this.queue.then(action);
    this.queue = next.catch(() => undefined);
    return next;
  }
}
