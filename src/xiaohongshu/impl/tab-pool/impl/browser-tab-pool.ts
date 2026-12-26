import { beforeDeadline } from "../../browser/impl/deadline.js";
import type { BrowserTab } from "../../pages/impl/browser-tab.js";
import { remainingTime, XiaohongshuError } from "../../../error/index.js";

interface Slot {
  tab: Promise<BrowserTab>;
  opened?: BrowserTab;
  busy: boolean;
  idleTimer?: ReturnType<typeof setTimeout>;
  retirement?: Promise<void>;
}

interface Request {
  key: string;
  deadline: number;
  resolve(slot: Slot): void;
  reject(error: unknown): void;
  timer: ReturnType<typeof setTimeout>;
}

function leaseTimeout(): XiaohongshuError {
  return new XiaohongshuError("timeout", "等待浏览器工作页超时。");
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

  async usePage<T>(key: string, deadline: number, work: (tab: BrowserTab) => Promise<T>): Promise<T> {
    const wait = remainingTime(deadline);
    if (this.closing) throw new XiaohongshuError("unknown_access_state", "网页会话已关闭，请重新调用。");
    const slot = await new Promise<Slot>((resolve, reject) => {
      const request: Request = {
        key, deadline, resolve, reject,
        timer: setTimeout(() => {
          this.waiters.delete(request);
          reject(leaseTimeout());
        }, Math.ceil(wait)),
      };
      this.waiters.add(request);
      this.dispatch();
    });
    try {
      return await beforeDeadline(deadline, async () => {
        const tab = await slot.tab;
        remainingTime(deadline);
        return work(tab);
      }, () => { void this.retire(key, slot); });
    } finally {
      if (this.slots.get(key) === slot && !this.closing && !slot.retirement) {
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
      if (Date.now() >= request.deadline) {
        this.waiters.delete(request);
        clearTimeout(request.timer);
        request.reject(leaseTimeout());
        continue;
      }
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
            newSlot.opened = opened;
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

  private retire(key: string, slot: Slot): Promise<void> {
    if (slot.retirement) return slot.retirement;
    clearTimeout(slot.idleTimer);
    slot.busy = true;
    // Closing an opened tab invalidates its page handle synchronously.
    // Keep the slot occupied until Playwright closes it, even after caller timeout.
    const closing = slot.opened ? slot.opened.close() : slot.tab.then(tab => tab.close());
    slot.retirement = closing.then(() => this.forget(key, slot), () => undefined);
    return slot.retirement;
  }
}
