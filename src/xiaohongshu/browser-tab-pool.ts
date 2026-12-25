import type { BrowserTab } from "./browser-tab.js";
import { remainingTime, XiaohongshuError } from "./error.js";

interface Slot {
  tab: Promise<BrowserTab>;
  busy: boolean;
  idleTimer?: ReturnType<typeof setTimeout>;
}

interface Request {
  key: string;
  resolve(slot: Slot): void;
  reject(error: unknown): void;
  timer: ReturnType<typeof setTimeout>;
}

export class BrowserTabPool {
  private readonly slots = new Map<string, Slot>();
  private readonly waiters = new Set<Request>();
  private closing?: Promise<void>;

  constructor(
    private readonly createTab: () => Promise<BrowserTab>,
    private readonly maxTabs: number,
    private readonly idleTtlMs: number,
  ) {}

  async use<T>(key: string, deadline: number, work: (tab: BrowserTab) => Promise<T>): Promise<T> {
    const wait = remainingTime(deadline);
    if (this.closing) throw new XiaohongshuError("unknown_access_state", "网页会话已关闭，请重新调用。");
    const slot = await new Promise<Slot>((resolve, reject) => {
      const request: Request = {
        key, resolve, reject,
        timer: setTimeout(() => {
          this.waiters.delete(request);
          reject(new XiaohongshuError("timeout", "等待浏览器工作页超时。"));
        }, wait),
      };
      this.waiters.add(request);
      this.dispatch();
    });
    try {
      const tab = await slot.tab;
      remainingTime(deadline);
      return await work(tab);
    } finally {
      if (this.slots.get(key) === slot && !this.closing) {
        slot.busy = false;
        this.slots.delete(key);
        this.slots.set(key, slot);
        slot.idleTimer = setTimeout(() => { void this.retire(key, slot); }, this.idleTtlMs);
        slot.idleTimer.unref();
        this.dispatch();
      }
    }
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      for (const request of this.waiters) {
        clearTimeout(request.timer);
        request.reject(new XiaohongshuError("unknown_access_state", "网页会话已关闭，请重新调用。"));
      }
      this.waiters.clear();
      await Promise.all([...this.slots].map(([key, slot]) => this.retire(key, slot)));
    });
    return this.closing;
  }

  private dispatch(): void {
    if (this.closing) return;
    for (const request of this.waiters) {
      let slot = this.slots.get(request.key);
      if (slot?.busy) continue;
      if (!slot) {
        if (this.slots.size >= this.maxTabs) {
          const oldest = [...this.slots].find(([, candidate]) => !candidate.busy);
          if (oldest) void this.retire(...oldest);
          continue;
        }
        const tab = Promise.resolve().then(this.createTab);
        const newSlot: Slot = { tab, busy: true };
        slot = newSlot;
        this.slots.set(request.key, slot);
        void tab.then(
          opened => {
            if (opened.isClosed()) this.forget(request.key, newSlot);
            else opened.onClose(() => this.forget(request.key, newSlot));
          },
          () => this.forget(request.key, newSlot),
        );
      }
      clearTimeout(slot.idleTimer);
      slot.busy = true;
      this.finish(request, slot);
    }
  }

  private finish(request: Request, slot: Slot): void {
    this.waiters.delete(request);
    clearTimeout(request.timer);
    request.resolve(slot);
  }

  private forget(key: string, slot: Slot): void {
    if (this.slots.get(key) !== slot) return;
    clearTimeout(slot.idleTimer);
    this.slots.delete(key);
    this.dispatch();
  }

  private async retire(key: string, slot: Slot): Promise<void> {
    clearTimeout(slot.idleTimer);
    slot.busy = true;
    await slot.tab.then(tab => tab.close()).catch(() => undefined);
    this.forget(key, slot);
  }
}
