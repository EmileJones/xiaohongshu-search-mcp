import { setTimeout as delay } from "node:timers/promises";
import { errors, type Page, type Response } from "playwright";
import { remainingTime } from "../../browser/impl/deadline.js";
import { classifyAccess, openExplore } from "../../utils/browser-page.js";
import { xiaohongshuOrigin as origin } from "../../constant/site.js";
import { XiaohongshuError } from "../../../error/index.js";
import type { Batch } from "../../types.js";

const searchPath = "/api/sns/web/v2/search/notes";
const cardLinks = 'a[href*="/search_result/"], a[href*="/explore/"]';
const emptyPattern = /没有找到相关|暂无相关|暂无搜索结果|没有搜索结果|没有搜到相关|换个关键词试试/;
const endPattern = /^(?:-\s*)?(?:THE END|没有更多了|没有更多内容|已经到底了|到底了)(?:\s*-)?$/i;

export type SearchHit = {
  id: string;
  originalHref: string;
  title: string | null;
  authorName: string | null;
  noteType: "image" | "video" | "unknown";
  sourceLink: string;
};

type CardData = Pick<SearchHit, "title" | "authorName" | "noteType">;
export type SearchState = {
  keyword: string;
  imageOnly: boolean;
  officialFilter?: boolean;
  pageNumber: number | null;
  metadata: Map<string, CardData>;
};
type SearchPayload = { pageNumber: number | null; end: boolean; count: number; notes: Map<string, CardData> };
export function searchState(keyword: string, imageOnly = true): SearchState {
  return { keyword, imageOnly, pageNumber: null, metadata: new Map() };
}

function displayText(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null;
}

function kind(value: unknown): SearchHit["noteType"] {
  if (value === "video") return "video";
  if (value === "normal" || value === "image") return "image";
  return "unknown";
}

export function isSearchUrl(value: string, keyword: string): boolean {
  const url = new URL(value);
  return url.origin === origin && /^\/search_result\/?$/.test(url.pathname) &&
    url.searchParams.get("keyword") === keyword;
}

function captureSearch(page: Page, state: SearchState) {
  let payload: SearchPayload | undefined;
  let status: number | undefined;
  let closed = false;
  const handler = (response: Response) => {
    const url = new URL(response.url());
    if (url.protocol !== "https:" || !url.hostname.endsWith(".xiaohongshu.com") ||
        url.pathname !== searchPath) return;
    let request;
    try {
      request = response.request().postDataJSON();
    } catch {
      return;
    }
    if (request?.keyword !== state.keyword) return;
    if (state.officialFilter && request.note_type !== 2) return;
    const pageNumber = Number.isSafeInteger(request.page) ? Number(request.page) : null;
    if (pageNumber !== null && state.pageNumber !== null && pageNumber <= state.pageNumber) return;
    status = response.status();
    if (!response.ok()) return;
    void response.json().then(body => {
      if (closed || body?.code !== 0 || !Array.isArray(body.data?.items) ||
          (payload?.pageNumber != null && pageNumber != null && pageNumber <= payload.pageNumber)) return;
      const notes = new Map<string, CardData>();
      for (const row of body.data.items) {
        const card = row?.note_card;
        const id = row?.id ?? card?.note_id;
        if (typeof id !== "string" || !card) continue;
        notes.set(id, {
          title: displayText(card.display_title) ?? displayText(card.title),
          authorName: displayText(card.user?.nickname) ?? displayText(card.user?.nick_name),
          noteType: kind(card.type),
        });
      }
      payload = { pageNumber, end: body.data.has_more === false, count: body.data.items.length, notes };
    }).catch(() => undefined);
  };
  page.on("response", handler);
  return {
    get payload() { return payload; },
    get status() { return status; },
    close() {
      closed = true;
      page.off("response", handler);
    },
  };
}

async function readScreen(page: Page) {
  return page.evaluate(({ origin, cardLinks, emptyPattern, endPattern }) => {
    const visible = (element: Element) => Boolean(element.getClientRects().length) &&
      getComputedStyle(element).visibility !== "hidden";
    const region = document.querySelector(".feeds-container") ?? document.querySelector(".search-result-container") ?? document;
    const text = (element: Element | null) => element instanceof HTMLElement && visible(element)
      ? element.innerText.trim() || null : null;
    const cards = [...region.querySelectorAll<HTMLAnchorElement>(cardLinks)].flatMap(anchor => {
      const url = URL.parse(anchor.href);
      const id = url && /^\/(?:search_result|explore)\/([\da-f]{24})\/?$/i.exec(url.pathname)?.[1];
      if (url?.origin !== origin || !id || !visible(anchor)) return [];
      const card = anchor.closest(".note-item, section") ?? anchor.parentElement ?? anchor;
      if (!url.searchParams.has("xsec_token") && !card.matches(".note-item, section")) return [];
      return [{
        id,
        originalHref: url.href,
        sourceLink: url.origin + url.pathname,
        title: text(card.querySelector(".footer .title, .title")) ?? anchor.getAttribute("title")?.trim() ?? null,
        authorName: text(card.querySelector(".author .name, .author-wrapper .name, .author-wrapper .author, .author")),
        noteType: card.querySelector(".play-icon, .video-icon, .video-mark") ? "video" as const : "unknown" as const,
      }];
    });
    const marker = (selector: string, pattern: RegExp) => [...region.querySelectorAll(selector)]
      .some(element => pattern.test(text(element) ?? ""));
    return {
      cards,
      end: marker(".end-container, .no-more", endPattern),
      empty: marker(".empty-container, .no-result, .empty-result, .error-container, .empty", emptyPattern),
    };
  }, { origin, cardLinks, emptyPattern, endPattern });
}

function mergeCards(cards: SearchHit[], metadata: Map<string, CardData>): SearchHit[] {
  const byId = new Map<string, SearchHit>();
  for (const card of cards) {
    const extra = metadata.get(card.id);
    const previous = byId.get(card.id);
    byId.set(card.id, {
      ...card,
      originalHref: previous?.originalHref.includes("xsec_token=") ? previous.originalHref : card.originalHref,
      title: previous?.title ?? card.title ?? extra?.title ?? null,
      authorName: previous?.authorName ?? card.authorName ?? extra?.authorName ?? null,
      noteType: card.noteType === "video" || previous?.noteType === "video" ? "video"
        : extra?.noteType ?? card.noteType,
    });
  }
  return [...byId.values()];
}

function searchHits(cards: SearchHit[], state: SearchState): SearchHit[] {
  const hits = mergeCards(cards, state.metadata);
  return state.imageOnly ? hits.filter(hit => hit.noteType === "image") : hits;
}

async function readBatch(
  page: Page, state: SearchState, deadline: number, capture: ReturnType<typeof captureSearch>,
  previous: Set<string>, initial: boolean,
): Promise<Batch<SearchHit>> {
  const stepDeadline = Math.min(deadline, Date.now() + 8_000);
  let latest: Awaited<ReturnType<typeof readScreen>> | undefined;
  let changed = false;
  for (;;) {
    await classifyAccess(page, capture.status);
    if (isSearchUrl(page.url(), state.keyword)) {
      const screen = await readScreen(page).catch(() => undefined);
      if (screen) {
        latest = screen;
        changed = latest.cards.some(card => !previous.has(card.id));
        const payload = capture.payload;
        const renderedBatch = payload?.notes.size
          ? latest.cards.some(card => !previous.has(card.id) && payload.notes.has(card.id))
          : changed;
        if (screen.empty || screen.end || (payload && (renderedBatch || payload.count === 0))) {
          if (renderedBatch) {
            // The matching response may precede the remaining cards in the same render.
            await delay(Math.max(0, Math.min(180, stepDeadline - Date.now())));
            await classifyAccess(page, capture.status);
            latest = await readScreen(page).catch(() => screen);
          }
          break;
        }
      }
    }
    if (Date.now() >= stepDeadline) break;
    await delay(Math.min(150, Math.max(0, stepDeadline - Date.now())));
  }

  const payload = capture.payload;
  if (payload) {
    if (payload.pageNumber !== null) state.pageNumber = payload.pageNumber;
    for (const [id, card] of payload.notes) state.metadata.set(id, card);
  }
  if (initial && (!latest || (!latest.cards.length && !latest.empty && !latest.end &&
      !(payload?.count === 0 && payload.end)))) {
    if (Date.now() >= deadline) throw new XiaohongshuError("timeout", "搜索操作超时。");
    throw new XiaohongshuError("unknown_access_state", "未能确认小红书搜索结果。");
  }
  return {
    items: searchHits(latest?.cards ?? [], state),
    end: Boolean(latest?.end || latest?.empty || (payload?.end && (changed || payload.count === 0))),
    advanced: changed && !initial,
  };
}

async function gotoSearch(page: Page, keyword: string, deadline: number): Promise<void> {
  const url = new URL("/search_result/", origin);
  url.searchParams.set("keyword", keyword);
  url.searchParams.set("source", "web_explore_feed");
  const result = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: remainingTime(deadline) })
    .catch(error => {
      if (error instanceof Error && error.message.includes("net::ERR_ABORTED")) return undefined;
      throw error;
    });
  if (page.url() !== "about:blank") await classifyAccess(page, result?.status());
}

async function preferImageSearch(page: Page, state: SearchState, mixed: Batch<SearchHit>, deadline: number) {
  const filter = page.getByText("筛选", { exact: true }).filter({ visible: true });
  if (await filter.count() !== 1) return mixed;
  const image = page.getByText("图文", { exact: true }).filter({ visible: true }).first();
  const actionTimeout = () => Math.min(1000, remainingTime(deadline));
  try {
    await filter.hover({ timeout: actionTimeout() });
    if (!await image.isVisible()) await filter.click({ timeout: actionTimeout() });
    if (!await image.isVisible()) return mixed;
  } catch (error) {
    if (error instanceof errors.TimeoutError) return mixed;
    throw error;
  }

  const filtered = searchState(state.keyword);
  filtered.officialFilter = true;
  const capture = captureSearch(page, filtered);
  try {
    await image.click({ timeout: actionTimeout() });
    const until = Math.min(deadline, Date.now() + 4000);
    while (!capture.payload && Date.now() < until) {
      await classifyAccess(page, capture.status);
      await delay(Math.min(100, Math.max(0, until - Date.now())));
    }
    if (capture.payload) {
      const batch = await readBatch(page, filtered, deadline, capture, new Set(), true);
      Object.assign(state, filtered);
      return batch;
    }
  } catch (error) {
    if (!(error instanceof errors.TimeoutError) && !(error instanceof XiaohongshuError &&
        error.code === "unknown_access_state" && isSearchUrl(page.url(), state.keyword))) throw error;
  } finally {
    capture.close();
  }

  // The click may have reset the result list. Load a new, unfiltered first batch.
  const fallback = searchState(state.keyword);
  const baseline = captureSearch(page, fallback);
  try {
    await gotoSearch(page, state.keyword, deadline);
    const batch = await readBatch(page, fallback, deadline, baseline, new Set(), true);
    Object.assign(state, fallback);
    return batch;
  } finally {
    baseline.close();
  }
}

export async function startSearch(page: Page, state: SearchState, deadline: number): Promise<Batch<SearchHit>> {
  const { keyword } = state;
  let navigation;
  try {
    const current = new URL(page.url());
    if (current.origin !== origin || !/^\/explore\/?$/.test(current.pathname)) {
      navigation = await openExplore(page, deadline);
    }
  } catch (error) {
    if (page.url() !== "about:blank") await classifyAccess(page);
    if (error instanceof errors.TimeoutError) throw new XiaohongshuError("timeout", "打开搜索入口超时。");
    throw error;
  }
  await classifyAccess(page, navigation, { allowLoginDialog: true });

  const capture = captureSearch(page, state);
  let mixed;
  try {
    const input = page.locator('#search-input:visible, input[placeholder*="搜索"]:visible').first();
    const inputReady = await input.waitFor({ state: "visible", timeout: Math.min(3_000, remainingTime(deadline)) })
      .then(() => true, error => {
        if (error instanceof errors.TimeoutError) return false;
        throw error;
      });
    try {
      if (!inputReady) {
        await classifyAccess(page, navigation);
        // The discover page can render a hidden search control. Open its public search page.
        await gotoSearch(page, keyword, deadline);
      } else if (await input.isEditable()) {
        await input.fill(keyword, { timeout: Math.min(5_000, remainingTime(deadline)) });
        await input.press("Enter", { timeout: Math.min(5_000, remainingTime(deadline)) });
      } else {
        await input.click({ timeout: Math.min(5_000, remainingTime(deadline)) });
      }
    } catch (error) {
      await classifyAccess(page, capture.status);
      if (error instanceof errors.TimeoutError)
        throw new XiaohongshuError("unknown_access_state", "未能操作小红书搜索框。");
      throw error;
    }
    mixed = await readBatch(page, state, deadline, capture, new Set(), true);
  } finally {
    capture.close();
  }
  return state.imageOnly ? preferImageSearch(page, state, mixed, deadline) : mixed;
}

export async function loadSearch(page: Page, state: SearchState, deadline: number): Promise<Batch<SearchHit>> {
  if (!isSearchUrl(page.url(), state.keyword))
    throw new XiaohongshuError("unknown_access_state", "当前网页无法继续读取该搜索。");

  await classifyAccess(page);
  const before = await readScreen(page);
  if (before.end || before.empty) return { items: searchHits(before.cards, state), end: true };
  const capture = captureSearch(page, state);
  try {
    await page.evaluate(selector => {
      const last = [...document.querySelectorAll<HTMLAnchorElement>(selector)].findLast(anchor =>
        anchor.getClientRects().length && /\/(?:search_result|explore)\/[\da-f]{24}(?:\?|$)/i.test(anchor.href));
      last?.scrollIntoView({ block: "end" });
      for (let node = last?.parentElement; node; node = node.parentElement) {
        if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY))
          node.scrollTop = node.scrollHeight;
      }
      window.scrollTo(0, document.documentElement.scrollHeight);
    }, cardLinks);
    return await readBatch(page, state, deadline, capture, new Set(before.cards.map(card => card.id)), false);
  } finally {
    capture.close();
  }
}
