import { setTimeout as delay } from "node:timers/promises";
import { errors, type Locator, type Page, type Response } from "playwright";
import type { BrowserTab, CurrentPage } from "./browser-tab.js";
import { classifyAccess } from "../../utils/browser-page.js";
import { remainingTime, XiaohongshuError } from "../../../error/index.js";
import type { Batch, NoteTarget } from "../../types.js";
import type { PageQuery } from "../../../entity/pagination.js";
import { detailId, type ReadNote } from "./note-detail.js";
import { searchState, startSearch, type SearchHit } from "./search-results.js";
import { imageCandidates } from "../../utils/download-image.js";
import { appendBatch, readList, type ListState } from "../../utils/pagination.js";
import { openNoteWithRecovery } from "./open-note.js";
import { canResumeSearch, SearchPage, type SearchResume } from "./search-page.js";

type RecordData = Record<string, unknown>;

type CommentRow = {
  id: string;
  authorName: string | null;
  text: string | null;
  postedAt: string | null;
  likeCount: number | null;
  pictures: Map<number, string[]>;
};

export type RootRow = CommentRow & { replyCount: number | null };
export type ReplyRow = CommentRow & { replyToAuthorName: string | null };

type VisibleComment = { id: string; text: string | null; author: string | null; replyTo: string | null };
type VisibleList = { present: boolean; rows: VisibleComment[]; endMarker: boolean; expand: boolean };

const rootPath = "/api/sns/web/v2/comment/page";
const replyPath = "/api/sns/web/v2/comment/sub/page";
const responseOrigins = new Set(["https://www.xiaohongshu.com", "https://edith.xiaohongshu.com"]);
const detail = ".note-detail-mask, .note-container, #noteContainer";
const commentsSelector = `:is(${detail}) .comments-container:visible`;
const commentIdPattern = /^[a-z\d_-]{1,128}$/i;
const renderWaitMs = 5_000;

type CommentState = {
  records: Map<string, { serial: number; raw: RecordData }>;
  rendered: Set<string>;
  last: { serial: number; ids: string[]; end: boolean } | undefined;
  blocked: { serial: number; status: number } | undefined;
};

function createState(): CommentState {
  return { records: new Map(), rendered: new Set(), last: undefined, blocked: undefined };
}

function record(value: unknown): RecordData {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as RecordData : {};
}

function id(value: unknown): string | undefined {
  return typeof value === "string" && commentIdPattern.test(value) ? value : undefined;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null;
}

function count(value: unknown): number | null {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function postedAt(value: unknown): string | null {
  // The site provides epoch milliseconds. Accept unambiguous epoch seconds as well.
  const number = count(value);
  if (number === null || number > 8_640_000_000_000_000) return null;
  return new Date(number > 9_999_999_999 ? number : number * 1000).toISOString();
}

function comment(row: VisibleComment, raw: RecordData): CommentRow {
  const pictures = new Map<number, string[]>();
  if (Array.isArray(raw.pictures)) {
    raw.pictures.forEach((picture, index) => {
      const candidates = imageCandidates(picture);
      if (candidates.length) pictures.set(index, candidates);
    });
  }
  return {
    id: row.id,
    authorName: row.author ?? text(record(raw.user_info).nickname),
    text: row.text ?? (raw.content === "" ? "" : null),
    postedAt: postedAt(raw.create_time),
    likeCount: count(raw.like_count),
    pictures,
  };
}

function rootRow(row: VisibleComment, raw: RecordData): RootRow {
  return { ...comment(row, raw), replyCount: count(raw.sub_comment_count) };
}

function replyRow(row: VisibleComment, raw: RecordData): ReplyRow {
  const target = record(raw.target_comment);
  return {
    ...comment(row, raw),
    replyToAuthorName: row.replyTo ?? text(record(target.user_info).nickname),
  };
}

const partialAccessCodes = new Set(["login_required", "access_restricted", "verification_required", "rate_limited"]);

function actionTimeout(error: unknown): never {
  if (error instanceof errors.TimeoutError) throw new XiaohongshuError("timeout", "读取小红书评论超时。");
  throw error;
}

export class NotePage {
  private readonly rootList: ListState<RootRow> = { entries: new Map(), end: false };
  private readonly replyLists = new Map<string, ListState<ReplyRow>>();
  private readonly rootResponses = createState();
  private readonly replyResponses = new Map<string, CommentState>();
  private serial = 0;
  private listening = false;
  private readonly readResponse = (response: Response) => this.onResponse(response);
  private readonly onClose = (page: Page) => this.stopObserving(page);
  private detail?: ReadNote;

  private constructor(
    private readonly tab: BrowserTab,
    readonly noteId: string,
    readonly keyword: string,
    readonly sourceLink: string,
    private resume?: SearchResume,
  ) {}

  static openFrom(
    tab: BrowserTab, caller: CurrentPage, target: NoteTarget, deadline: number,
    resume?: SearchResume, hit?: SearchHit,
  ): Promise<NotePage> {
    return tab.transition(caller, async page => {
      const source = new URL(target.originalHref);
      const note = new NotePage(tab, target.id, target.keyword, source.origin + source.pathname, resume);
      note.observe(page);
      const { detail, recovered } = await openNoteWithRecovery(page, target, deadline);
      if (recovered) note.resume = undefined;
      note.detail = {
        ...detail,
        title: detail.title ?? hit?.title ?? null,
        authorName: detail.authorName ?? hit?.authorName ?? null,
        noteType: detail.noteType === "unknown" ? hit?.noteType ?? "unknown" : detail.noteType,
      };
      return note;
    }, note => note);
  }

  readDetail(deadline: number): Promise<ReadNote> {
    return this.tab.run(this, async page => {
      await this.assertDetail(page, deadline);
      if (!this.detail) throw new XiaohongshuError("unknown_access_state", "当前笔记详情尚未就绪。");
      return this.detail;
    });
  }

  listComments(query: PageQuery, deadline: number) {
    return this.tab.run(this, async page => {
      const list = this.rootList;
      return readList(list, query, async () => {
        await this.assertDetail(page, deadline);
        return list.entries.size || list.end ? { items: [], end: list.end } : this.readRoots(page, deadline);
      }, () => this.loadRoots(page, deadline), deadline);
    });
  }

  listReplies(rootId: string, query: PageQuery, deadline: number) {
    return this.tab.run(this, async page => {
      let list = this.replyLists.get(rootId);
      if (!list) {
        await this.assertDetail(page, deadline);
        await this.findRoot(page, rootId, deadline);
        list = this.replyList(rootId);
      }
      const replies = list;
      return readList(replies, query, async () => {
        await this.assertDetail(page, deadline);
        return replies.entries.size || replies.end
          ? { items: [], end: replies.end } : this.readReplies(page, rootId, deadline);
      }, () => this.loadReplies(page, rootId, deadline), deadline);
    });
  }

  findComment(rootId: string, replyId: string | undefined, deadline: number): Promise<RootRow | ReplyRow> {
    return this.tab.run(this, async page => {
      await this.assertDetail(page, deadline);
      const root = await this.findRoot(page, rootId, deadline);
      if (replyId === undefined) return root;

      const list = this.replyList(rootId);
      return this.findRow(list, replyId,
        () => this.readReplies(page, rootId, deadline), () => this.loadReplies(page, rootId, deadline),
        () => this.checkAccess(page, this.replyState(rootId), deadline));
    });
  }

  backToSearch(deadline: number): Promise<SearchPage> {
    return this.tab.transition(this, async page => {
      this.stopObserving(page);
      const resume = this.resume;
      if (resume) {
        await page.goBack({
          waitUntil: "domcontentloaded", timeout: Math.min(1500, remainingTime(deadline)),
        }).catch(error => {
          if (!(error instanceof errors.TimeoutError) &&
              !(error instanceof Error && error.message.includes("net::ERR_ABORTED"))) throw error;
        });
        if (await canResumeSearch(page, resume)) {
          return {
            search: resume.search,
            results: { items: [...resume.results.entries.values()], end: resume.results.end },
          };
        }
        if (page.url() !== "about:blank") await classifyAccess(page);
      }
      if (!this.keyword) throw new XiaohongshuError("unknown_access_state", "当前笔记没有可恢复的搜索页面。");
      const search = searchState(this.keyword);
      return { search, results: await startSearch(page, search, deadline) };
    }, ({ search, results }) => new SearchPage(this.tab, this.keyword, search, results));
  }

  private async assertDetail(page: Page, deadline: number): Promise<void> {
    remainingTime(deadline);
    await classifyAccess(page);
    if (detailId(page.url()) !== this.noteId) {
      throw new XiaohongshuError("unknown_access_state", "当前工作页已不在目标笔记详情。");
    }
  }

  private replyList(rootId: string): ListState<ReplyRow> {
    let list = this.replyLists.get(rootId);
    if (!list) {
      list = { entries: new Map(), end: false };
      this.replyLists.set(rootId, list);
    }
    return list;
  }

  private findRoot(page: Page, rootId: string, deadline: number) {
    return this.findRow(this.rootList, rootId,
      () => this.readRoots(page, deadline), () => this.loadRoots(page, deadline),
      () => this.checkAccess(page, this.rootResponses, deadline));
  }

  private async findRow<T extends { id: string }>(
    list: ListState<T>, id: string, initial: () => Promise<Batch<T>>, advance: () => Promise<Batch<T>>,
    check: () => Promise<void>,
  ): Promise<T> {
    if (!list.entries.size && !list.end) appendBatch(list, await initial());
    let stalled = 0;
    for (let step = 0; !list.entries.has(id) && !list.end && step < 10; step++) {
      await check();
      stalled = appendBatch(list, await advance()) ? 0 : stalled + 1;
      if (stalled === 2) break;
    }
    const row = list.entries.get(id);
    if (row) return row;
    await check();
    throw new XiaohongshuError("comment_unavailable", "目标评论不在指定笔记或回复列表中。");
  }

  private observe(page: Page): void {
    this.listening = true;
    page.on("response", this.readResponse);
    page.once("close", this.onClose);
  }

  private stopObserving(page: Page): void {
    this.listening = false;
    page.off("response", this.readResponse);
    page.off("close", this.onClose);
  }

  private async readRoots(page: Page, deadline: number): Promise<Batch<RootRow>> {
    const result = await this.waitForRows(page, this.rootResponses, undefined, rootRow, deadline);
    if (!result.items.length && !result.end && !this.rootResponses.last) {
      throw new XiaohongshuError("unknown_access_state", "未能确认该笔记的评论列表。");
    }
    return result;
  }

  private async loadRoots(page: Page, deadline: number): Promise<Batch<RootRow>> {
    const previous = await this.snapshot(page, this.rootResponses, undefined, rootRow, deadline);
    if (previous.end) return previous;
    await this.checkAccess(page, this.rootResponses, deadline);
    const serial = this.serial;
    const container = this.container(page);
    if (await container.count() !== 1) return previous;
    await container.evaluate(element => {
      const roots = element.querySelectorAll(".parent-comment");
      roots[roots.length - 1]?.scrollIntoView({ block: "end" });
      for (let target: Element | null = element; target; target = target.parentElement) {
        if (target.scrollHeight > target.clientHeight && /auto|scroll/.test(getComputedStyle(target).overflowY)) {
          target.scrollTop = target.scrollHeight;
        }
      }
    }, undefined, { timeout: remainingTime(deadline) }).catch(actionTimeout);
    return this.waitForRows(page, this.rootResponses, undefined, rootRow, deadline, serial);
  }

  private async readReplies(page: Page, rootId: string, deadline: number): Promise<Batch<ReplyRow>> {
    if (await this.root(page, rootId).count() !== 1) {
      await this.checkAccess(page, this.rootResponses, deadline);
      throw new XiaohongshuError("comment_unavailable", "当前详情无法定位该主评论。");
    }
    return this.waitForRows(page, this.replyState(rootId), rootId, replyRow, deadline);
  }

  private async loadReplies(page: Page, rootId: string, deadline: number): Promise<Batch<ReplyRow>> {
    const state = this.replyState(rootId);
    const previous = await this.snapshot(page, state, rootId, replyRow, deadline);
    if (previous.end) return previous;
    await this.checkAccess(page, state, deadline);
    const control = this.root(page, rootId).locator(".show-more:visible");
    if (await control.count() !== 1) return previous;
    const serial = this.serial;
    await control.click({ timeout: remainingTime(deadline) }).catch(actionTimeout);
    return this.waitForRows(page, state, rootId, replyRow, deadline, serial);
  }

  private container(page: Page): Locator {
    return page.locator(commentsSelector);
  }

  private root(page: Page, rootId: string): Locator {
    if (!commentIdPattern.test(rootId)) throw new XiaohongshuError("invalid_input", "主评论 ID 无效。");
    return this.container(page).locator(".parent-comment:visible").filter({
      has: page.locator(`.comment-item[id="comment-${rootId}"]:not(.reply-container *)`),
    });
  }

  private replyState(rootId: string): CommentState {
    let state = this.replyResponses.get(rootId);
    if (!state) {
      state = createState();
      this.replyResponses.set(rootId, state);
    }
    return state;
  }

  private onResponse(response: Response): void {
    const url = new URL(response.url());
    if (!responseOrigins.has(url.origin) || (url.pathname !== rootPath && url.pathname !== replyPath)) return;
    const requestNote = url.searchParams.get("note_id");
    if (requestNote && requestNote !== this.noteId) return;
    const rootId = url.pathname === replyPath ? id(url.searchParams.get("root_comment_id")) : undefined;
    if (url.pathname === replyPath && !rootId) return;
    void this.capture(response, ++this.serial, rootId, requestNote === this.noteId).catch(() => {});
  }

  private async capture(
    response: Response, serial: number, rootId: string | undefined, noteMatched: boolean,
  ): Promise<void> {
    const status = response.status();
    const state = rootId === undefined ? this.rootResponses : this.replyState(rootId);
    if ([401, 403, 429].includes(status) && (noteMatched || rootId !== undefined && this.rootResponses.records.has(rootId))) {
      this.rememberBlock(state, serial, status);
      return;
    }
    if (!response.ok()) return;
    const body = record(await response.json());
    if (!this.listening) return;
    if (body.code === -101 && (noteMatched || rootId !== undefined && this.rootResponses.records.has(rootId))) {
      this.rememberBlock(state, serial, 401);
      return;
    }
    const data = record(body.data);
    if (body.code !== 0 || !Array.isArray(data.comments)) return;
    const records = data.comments.map(record);
    if (!noteMatched && !records.every(row => row.note_id === this.noteId)) return;
    if (!noteMatched && !records.length && (rootId === undefined || !this.rootResponses.records.has(rootId))) return;

    const ids: string[] = [];
    for (const row of records) {
      const commentId = id(row.id);
      if (!commentId || (rootId === commentId) || (typeof row.note_id === "string" && row.note_id !== this.noteId)) continue;
      if (serial > (state.records.get(commentId)?.serial ?? 0)) state.records.set(commentId, { serial, raw: row });
      ids.push(commentId);
      if (rootId === undefined && Array.isArray(row.sub_comments)) {
        const inline = this.replyState(commentId);
        for (const raw of row.sub_comments) {
          const reply = record(raw);
          const replyId = id(reply.id);
          if (replyId && replyId !== commentId && (reply.note_id === undefined || reply.note_id === this.noteId)) {
            if (!inline.records.has(replyId)) inline.records.set(replyId, { serial, raw: reply });
          }
        }
      }
    }
    if (!state.last || serial > state.last.serial) {
      // A response containing only mismatched or malformed rows cannot prove the end.
      state.last = { serial, ids, end: data.has_more === false && (records.length === 0 || ids.length > 0) };
    }
    if (state.blocked && state.blocked.serial < serial) state.blocked = undefined;
  }

  private rememberBlock(state: CommentState, serial: number, status: number): void {
    if (serial > (state.last?.serial ?? 0) && serial > (state.blocked?.serial ?? 0)) {
      state.blocked = { serial, status };
    }
  }

  private async checkAccess(page: Page, state: CommentState, deadline: number): Promise<void> {
    if (Date.now() >= deadline) throw new XiaohongshuError("timeout", "读取小红书评论超时。");
    await classifyAccess(page, state.blocked?.status);
  }

  private async snapshot<T>(
    page: Page,
    state: CommentState,
    rootId: string | undefined,
    parse: (row: VisibleComment, raw: RecordData) => T,
    deadline: number,
  ): Promise<Batch<T>> {
    const locator = rootId === undefined ? this.container(page) : this.root(page, rootId);
    const visible = await this.visibleList(locator, rootId !== undefined, deadline);
    const items: T[] = [];
    for (const row of visible.rows) {
      const matched = state.records.get(row.id);
      if (!matched) continue;
      state.rendered.add(row.id);
      items.push(parse(row, matched.raw));
    }
    const responseEnd = state.last?.end === true && state.last.ids.every(commentId => state.rendered.has(commentId));
    const inlineEnd = rootId !== undefined && visible.present && !visible.expand &&
      this.rootResponses.records.get(rootId)?.raw.sub_comment_has_more === false &&
      [...state.records.keys()].every(commentId => state.rendered.has(commentId));
    const markerEnd = visible.endMarker && items.length === visible.rows.length &&
      (rootId !== undefined || state.last !== undefined);
    return { items, end: responseEnd || markerEnd || inlineEnd };
  }

  private async waitForRows<T>(
    page: Page,
    state: CommentState,
    rootId: string | undefined,
    parse: (row: VisibleComment, raw: RecordData) => T,
    deadline: number,
    after?: number,
  ): Promise<Batch<T>> {
    const until = Math.min(deadline, Date.now() + renderWaitMs);
    for (;;) {
      const result = await this.snapshot(page, state, rootId, parse, deadline);
      try {
        await this.checkAccess(page, state, deadline);
      } catch (error) {
        if (result.items.length && error instanceof XiaohongshuError && partialAccessCodes.has(error.code)) return result;
        throw error;
      }
      const last = state.last;
      const expectedIds = last?.ids ?? (rootId === undefined ? [] : [...state.records.keys()]);
      const rendered = expectedIds.every(commentId => state.rendered.has(commentId));
      if (result.end || (after !== undefined && last && last.serial > after && rendered) ||
          (after === undefined && result.items.length > 0 && rendered)) return result;
      if (after === undefined && rootId !== undefined && last === undefined &&
          this.rootResponses.records.has(rootId) && state.records.size === 0) return result;
      if (Date.now() >= until) {
        if (Date.now() >= deadline && !result.items.length) await this.checkAccess(page, state, deadline);
        return result;
      }
      await delay(Math.min(150, Math.max(1, until - Date.now())));
    }
  }

  private async visibleList(locator: Locator, replies: boolean, deadline: number): Promise<VisibleList> {
    if (await locator.count() !== 1) return { present: false, rows: [], endMarker: false, expand: false };
    return locator.evaluate((scope, insideReplies) => {
      const visible = (element: Element) => element.getClientRects().length > 0 &&
        getComputedStyle(element).visibility === "visible";
      const read = (element: Element, selector: string) => {
        const node = [...element.querySelectorAll<HTMLElement>(selector)]
          .find(child => child.closest(".comment-item") === element && visible(child));
        return node?.innerText.trim() ?? null;
      };
      const elements = insideReplies ? [...scope.querySelectorAll(".reply-container .comment-item[id]")] :
        [...scope.querySelectorAll(".parent-comment")].flatMap(parent => {
          const items = [...parent.querySelectorAll(".comment-item[id]")]
            .filter(item => item.closest(".parent-comment") === parent && !item.closest(".reply-container"));
          return items.length === 1 ? items : [];
        });
      const rows = elements.filter(element => element.id.startsWith("comment-") && visible(element)).map(element => ({
        id: element.id.slice("comment-".length),
        text: read(element, ".note-text, .comment-content, .content > .text"),
        author: read(element, ".author .name, .author .nickname"),
        replyTo: read(element, ".reply-to .name, .reply-to .nickname, .reply-user .name"),
      }));
      const endMarker = [...scope.querySelectorAll<HTMLElement>(".end-container")].some(marker =>
        visible(marker) && (insideReplies || !marker.closest(".parent-comment")) &&
        /THE\s*END|没有更多|已显示全部评论/i.test(marker.innerText));
      return { present: true, rows, endMarker, expand: [...scope.querySelectorAll(".show-more")].some(visible) };
    }, replies, { timeout: remainingTime(deadline) }).catch(actionTimeout);
  }
}
