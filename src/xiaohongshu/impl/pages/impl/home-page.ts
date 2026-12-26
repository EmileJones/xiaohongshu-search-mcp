import { errors, type Page } from "playwright";
import { classifyAccess } from "../../utils/browser-page.js";
import { xiaohongshuOrigin } from "../../constant/site.js";
import { checkLogin } from "../../login/login-status.js";
import type { BrowserTab } from "./browser-tab.js";
import { remainingTime, XiaohongshuError, type ErrorCode } from "../../../error/index.js";
import { searchState, startSearch, type SearchHit } from "./search-results.js";
import type { NoteTarget } from "../../types.js";
import { NotePage } from "./note-page.js";
import { SearchPage } from "./search-page.js";

const unavailable: ReadonlySet<ErrorCode> = new Set([
  "access_restricted", "login_required", "note_unavailable", "rate_limited", "verification_required",
]);

async function firstHomepageNote(page: Page, deadline: number): Promise<NoteTarget | undefined> {
  const url = new URL(page.url());
  if (url.origin !== xiaohongshuOrigin || !/^\/explore\/?$/.test(url.pathname)) {
    await classifyAccess(page);
    return undefined;
  }

  await classifyAccess(page);
  const target = await page.waitForFunction(origin => {
    const cards = document.querySelectorAll<HTMLAnchorElement>("section.note-item a[href]");
    for (const card of cards) {
      if (!card.getClientRects().length || getComputedStyle(card).visibility !== "visible") continue;
      const url = URL.parse(card.href);
      if (url?.origin !== origin) continue;
      const id = /^\/explore\/([\da-f]{24})\/?$/i.exec(url.pathname)?.[1];
      if (id) return { id, originalHref: url.href, keyword: "" };
    }
    return null;
  }, xiaohongshuOrigin, { timeout: Math.min(4_500, remainingTime(deadline)) }).catch(error => {
    if (error instanceof errors.TimeoutError) return undefined;
    throw error;
  });

  if (!target) {
    await classifyAccess(page);
    return undefined;
  }
  try {
    return await target.jsonValue() ?? undefined;
  } finally {
    await target.dispose();
  }
}

export class HomePage {
  constructor(private readonly tab: BrowserTab) {}

  checkAccount(deadline: number) {
    return this.tab.run(this, page => checkLogin(page, deadline));
  }

  search(keyword: string, deadline: number): Promise<SearchPage> {
    const search = searchState(keyword);
    return this.tab.transition(this, page => startSearch(page, search, deadline),
      initial => new SearchPage(this.tab, keyword, search, initial));
  }

  openNote(hit: SearchHit, deadline: number): Promise<NotePage> {
    return NotePage.openFrom(this.tab, this, { ...hit, keyword: "" }, deadline, undefined, hit);
  }

  async openFirstNote(deadline: number): Promise<NotePage | undefined> {
    const target = await this.tab.run(this, page => firstHomepageNote(page, deadline));
    if (target) return NotePage.openFrom(this.tab, this, target, deadline);
  }

  async probeHomepageNote(deadline: number): Promise<"readable" | "unavailable" | "unknown"> {
    try {
      return await this.openFirstNote(deadline) ? "readable" : "unknown";
    } catch (error) {
      if (error instanceof XiaohongshuError) {
        if (error.code === "stale_page") throw error;
        if (unavailable.has(error.code)) return "unavailable";
      }
      return "unknown";
    }
  }
}
