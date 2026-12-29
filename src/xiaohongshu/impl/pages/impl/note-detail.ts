import { setTimeout as delay } from "node:timers/promises";
import { errors, type Page, type Response } from "playwright";
import { remainingTime } from "../../browser/impl/deadline.js";
import { classifyAccess } from "../../utils/browser-page.js";
import { xiaohongshuOrigin as origin } from "../../constant/site.js";
import { XiaohongshuError } from "../../../error/index.js";
import type { NoteTarget } from "../../types.js";
import { imageCandidates } from "../../utils/download-image.js";

const feedPath = "/api/sns/web/v1/feed";
const detailSelector = ".note-detail-mask, #noteContainer, .note-container";

export type ReadNote = {
  title: string | null;
  authorName: string | null;
  noteType: "image" | "video" | "unknown";
  text: string | null;
  images: Map<number, string[]>;
  albumLength: number | null;
};

type FeedNote = {
  title?: unknown;
  user?: { nickname?: unknown; nick_name?: unknown };
  desc?: unknown;
  type?: unknown;
  image_list?: unknown;
};

type PageImage = {
  urlDefault?: unknown;
  urlPre?: unknown;
  url?: unknown;
  infoList?: { url?: unknown }[];
};

export function detailId(value: string): string | undefined {
  const url = URL.parse(value);
  if (url?.origin !== origin) return undefined;
  return /^\/(?:explore|search_result)\/([\da-f]{24})\/?$/i.exec(url.pathname)?.[1];
}

function noteUnavailable(): XiaohongshuError {
  return new XiaohongshuError("note_unavailable", "小红书网页显示该笔记无法浏览。");
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null;
}

async function readVisibleDetail(page: Page, noteId: string) {
  return page.evaluate(({ selector, noteId }) => {
    const visible = (element: Element) => Boolean(element.getClientRects().length) &&
      getComputedStyle(element).visibility !== "hidden";
    const root = [...document.querySelectorAll(selector)].find(visible);
    if (!root) return null;
    const getText = (selector: string): string | null => {
      const node = [...root.querySelectorAll<HTMLElement>(selector)].find(visible);
      return node?.innerText.trim() ?? null;
    };
    const slides = [...root.querySelectorAll(".swiper-slide[data-swiper-slide-index]")].flatMap(slide => {
      const rawIndex = slide.getAttribute("data-swiper-slide-index");
      if (!rawIndex || !/^\d+$/.test(rawIndex)) return [];
      const index = Number(rawIndex);
      if (!Number.isSafeInteger(index)) return [];
      const image = slide.querySelector("img");
      const urls = [...new Set([image?.getAttribute("src"), image?.getAttribute("data-src"), image?.currentSrc])]
        .flatMap(value => {
          const url = value ? URL.parse(value, document.baseURI) : null;
          return url && ["http:", "https:"].includes(url.protocol) ? [url.href] : [];
        });
      return [{ index, urls }];
    });
    const state = (window as Window & {
      __INITIAL_STATE__?: { note?: { noteDetailMap?: Record<string, {
        note?: { noteId?: unknown; type?: unknown; imageList?: PageImage[] };
      }> } };
    }).__INITIAL_STATE__;
    const initialNote = state?.note?.noteDetailMap?.[noteId]?.note;
    const pageNote = initialNote?.noteId === noteId ? initialNote : undefined;
    const pageAlbum = Array.isArray(pageNote?.imageList) ? pageNote.imageList.map(entry => ({
      url_default: entry?.urlDefault,
      url_pre: entry?.urlPre,
      url: entry?.url,
      info_list: Array.isArray(entry?.infoList) ? entry.infoList.map(item => ({ url: item?.url })) : undefined,
    })) : [];
    return {
      title: getText("#detail-title, .note-content .title"),
      authorName: getText(".author-container .username, .author-wrapper .username, .author-container .name"),
      text: getText("#detail-desc, .note-content .desc, #detailDesc, .desc"),
      hasContent: [...root.querySelectorAll(
        "#detail-title, #detail-desc, .note-content, .media-container, .swiper-slide, .comments-container",
      )].some(visible),
      video: pageNote?.type === "video" || Boolean(root.querySelector("video, .video-player")),
      pageAlbum,
      slides,
    };
  }, { selector: detailSelector, noteId });
}

function readNote(ui: NonNullable<Awaited<ReturnType<typeof readVisibleDetail>>>, note?: FeedNote): ReadNote {
  const noteType = note?.type === "video" || ui.video ? "video"
    : note?.type === "normal" || note?.type === "image" || ui.pageAlbum.length > 0 ||
      ui.slides.length > 0 ? "image" : "unknown";
  const images = new Map<number, string[]>();
  const album = Array.isArray(note?.image_list) ? note.image_list : null;
  const albumLength = album?.length || ui.pageAlbum.length || (ui.slides.length ? null : album?.length ?? null);
  const dom = new Map<number, string[]>();
  for (const { index, urls } of ui.slides) {
    dom.set(index, [...new Set([...(dom.get(index) ?? []), ...urls])]);
  }

  if (noteType !== "video") {
    if (albumLength !== null) {
      for (let index = 0; index < albumLength; index++) {
        const candidates = [...new Set([
          ...imageCandidates(album?.[index]),
          ...imageCandidates(ui.pageAlbum[index]),
          ...(dom.get(index) ?? []),
        ])];
        if (candidates.length) images.set(index, candidates);
      }
    } else {
      for (const [index, candidates] of [...dom].sort(([left], [right]) => left - right)) {
        if (candidates.length) images.set(index, candidates);
      }
    }
  }

  return {
    title: ui.title || text(note?.title),
    authorName: ui.authorName || text(note?.user?.nickname) || text(note?.user?.nick_name),
    noteType,
    text: ui.text || (note?.desc === "" ? "" : null),
    images,
    albumLength: noteType === "video" ? 0 : albumLength,
  };
}

async function assertAvailable(page: Page, status?: number): Promise<void> {
  await classifyAccess(page, status === 404 ? undefined : status);
  if (status === 404 || /^\/404\/?$/.test(new URL(page.url()).pathname)) throw noteUnavailable();
  const unavailable = page.locator(".error-container:visible, .note-unavailable:visible")
    .getByText(/当前笔记暂时无法浏览|该内容无法展示|笔记已删除|笔记不存在/).first();
  if (await unavailable.isVisible()) throw noteUnavailable();
}

export async function openNote(
  page: Page, note: NoteTarget, deadline: number,
): Promise<ReadNote> {
  if (detailId(note.originalHref) !== note.id)
    throw new XiaohongshuError("note_unavailable", "笔记卡片中的网页地址无效。");

  let payload: FeedNote | undefined;
  let feedStatus: number | undefined;
  let closed = false;
  const handler = (response: Response) => {
    const url = new URL(response.url());
    if (url.protocol !== "https:" || !url.hostname.endsWith(".xiaohongshu.com") ||
        url.pathname !== feedPath) return;

    let request;
    try {
      request = response.request().postDataJSON();
    } catch {
      // Successful response rows can still identify the note.
    }
    const matchesRequest = request?.source_note_id === note.id || request?.note_id === note.id ||
      url.searchParams.get("note_id") === note.id;
    if (!response.ok()) {
      if (matchesRequest) feedStatus = response.status();
      return;
    }
    void response.json().then(body => {
      if (closed || body?.code !== 0 || !Array.isArray(body.data?.items)) return;
      for (const row of body.data.items) {
        const card = row?.note_card;
        if (card && (card.note_id ?? row.id ?? row.note_id) === note.id) {
          payload = card;
          break;
        }
      }
    }).catch(() => undefined);
  };

  page.on("response", handler);
  try {
    const links = page.locator([
      'a[href*="/search_result/' + note.id + '"]:visible',
      'a[href*="/explore/' + note.id + '"]:visible',
    ].join(","));
    const withToken = links.and(page.locator('a[href*="xsec_token="]')).first();
    const link = await withToken.isVisible() ? withToken : links.first();
    const canClick = /^\/(?:search_result|explore)\/?$/.test(new URL(page.url()).pathname) && await link.isVisible() &&
      detailId(await link.evaluate((anchor: HTMLAnchorElement) => anchor.href, undefined,
        { timeout: Math.min(2_000, remainingTime(deadline)) })) === note.id;
    if (canClick) {
      await link.click({ timeout: Math.min(5_000, remainingTime(deadline)) });
    } else {
      let response;
      try {
        response = await page.goto(note.originalHref, { waitUntil: "domcontentloaded", timeout: remainingTime(deadline) });
      } catch (error) {
        if (page.url() !== "about:blank") await assertAvailable(page);
        if (!(error instanceof Error) || !error.message.includes("net::ERR_ABORTED")) throw error;
      }
      await assertAvailable(page, response?.status());
    }

    const stepDeadline = Math.min(deadline, Date.now() + 8_000);
    let readySince: number | undefined;
    for (;;) {
      await assertAvailable(page, feedStatus);
      if (detailId(page.url()) === note.id) {
        const ui = await readVisibleDetail(page, note.id).catch(() => null);
        if (ui?.hasContent) {
          readySince ??= Date.now();
          const pendingBody = typeof payload?.desc === "string" && Boolean(payload.desc.trim()) && !ui.text;
          const hasAlbum = (Array.isArray(payload?.image_list) && payload.image_list.length > 0) ||
            ui.pageAlbum.length > 0 || ui.slides.some(slide => slide.urls.length > 0);
          if ((payload && !pendingBody && (hasAlbum || ui.video || payload.type === "video")) ||
              Date.now() - readySince >= 1_200 || Date.now() >= stepDeadline) {
            return readNote(ui, payload);
          }
        }
      }
      if (Date.now() >= stepDeadline) break;
      await delay(Math.min(150, stepDeadline - Date.now()));
    }

    if (Date.now() >= deadline) throw new XiaohongshuError("timeout", "读取笔记详情超时。");
    throw new XiaohongshuError("unknown_access_state", "未能确认目标笔记详情已显示。");
  } catch (error) {
    if (error instanceof errors.TimeoutError) {
      if (page.url() !== "about:blank") await assertAvailable(page);
      throw new XiaohongshuError("timeout", "读取笔记详情超时。");
    }
    throw error;
  } finally {
    closed = true;
    page.off("response", handler);
  }
}
