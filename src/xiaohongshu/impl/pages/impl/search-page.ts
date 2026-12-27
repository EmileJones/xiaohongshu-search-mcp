import type { Page } from "playwright";
import type { BrowserTab } from "./browser-tab.js";
import type { PageQuery } from "../../../entity/pagination.js";
import { remainingTime, XiaohongshuError } from "../../../error/index.js";
import { isSearchUrl, loadSearch, searchState, startSearch, type SearchHit, type SearchState } from "./search-results.js";
import type { Batch } from "../../types.js";
import { appendBatch, readList, type ListState } from "../../utils/pagination.js";
import { NotePage } from "./note-page.js";

export interface SearchResume {
  documentTime: number;
  search: SearchState;
  results: ListState<SearchHit>;
}

export class SearchPage {
  private readonly results: ListState<SearchHit> = { entries: new Map(), end: false };
  private searchSession?: SearchState;

  constructor(
    private readonly tab: BrowserTab,
    readonly keyword: string,
    search?: SearchState,
    initial?: Batch<SearchHit>,
  ) {
    this.searchSession = search;
    if (initial) appendBatch(this.results, initial);
  }

  listNotes(query: PageQuery, deadline: number) {
    return this.tab.run(this, page => {
      const search = this.searchSession ?? searchState(this.keyword);
      return readList(this.results, query, this.searchSession ? undefined : () => this.start(page, search, deadline),
        () => loadSearch(page, search, deadline), deadline);
    });
  }

  async openNote(noteId: string, deadline: number): Promise<NotePage> {
    const { hit, resume } = await this.tab.run(this, async page => {
      const search = this.searchSession ?? searchState(this.keyword);
      if (!this.searchSession) appendBatch(this.results, await this.start(page, search, deadline));
      const hit = await this.findHit(page, search, noteId, deadline);
      return {
        hit,
        resume: {
          documentTime: await page.evaluate(() => performance.timeOrigin),
          search,
          results: this.results,
        },
      };
    });
    return NotePage.openFrom(this.tab, this, { ...hit, keyword: this.keyword }, deadline, resume, hit);
  }

  private async start(page: Page, search: SearchState, deadline: number) {
    const batch = await startSearch(page, search, deadline);
    this.searchSession = search;
    return batch;
  }

  private async findHit(page: Page, search: SearchState, noteId: string, deadline: number) {
    let noProgress = 0;
    for (let step = 0; !this.results.entries.has(noteId) && !this.results.end && step < 10; step++) {
      remainingTime(deadline);
      const batch = await loadSearch(page, search, deadline);
      noProgress = appendBatch(this.results, batch) || batch.advanced ? 0 : noProgress + 1;
      if (noProgress === 2) break;
    }
    const hit = this.results.entries.get(noteId);
    if (!hit) throw new XiaohongshuError("note_unavailable", "搜索结果中未找到指定笔记。");
    return hit;
  }
}

export async function canResumeSearch(page: Page, resume: SearchResume): Promise<boolean> {
  if (!isSearchUrl(page.url(), resume.search.keyword)) return false;
  const lastId = [...resume.results.entries.keys()].at(-1);
  return page.evaluate(({ previous, lastId }) => {
    const overlay = document.querySelector(".note-detail-mask, #noteContainer");
    if (performance.timeOrigin !== previous || overlay?.getClientRects().length) return false;
    return !lastId || [...document.querySelectorAll<HTMLAnchorElement>("a[href]")].some(anchor => {
      const url = URL.parse(anchor.href);
      return url?.origin === location.origin && anchor.getClientRects().length > 0 &&
        (url.pathname === "/search_result/" + lastId || url.pathname === "/explore/" + lastId);
    });
  }, { previous: resume.documentTime, lastId });
}
