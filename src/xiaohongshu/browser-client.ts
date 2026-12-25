import { beforeDeadline } from "../browser/deadline.js";
import type { BrowserSession } from "../browser/session.js";
import type { AppConfig } from "../config/types.js";
import type { BrowserTab } from "./browser-tab.js";
import { BrowserTabPool } from "./browser-tab-pool.js";
import type { ListCommentsInput, ListRepliesInput, Reply, RootComment, ViewCommentImageInput } from "./entity/comment.js";
import type { LoginCheckResult } from "./entity/login.js";
import type { NoteLocation, SearchNotesInput, ViewNoteImageInput } from "./entity/note.js";
import { remainingTime, XiaohongshuError } from "./error.js";
import type { XiaohongshuOperations } from "./operations.js";
import { detailId } from "./operations/detail.js";
import { downloadImage } from "./operations/image.js";
import type { SearchHit } from "./operations/search.js";
import { HomePage } from "./pages/home-page.js";
import { NotePage, type ReplyRow, type RootRow } from "./pages/note-page.js";
import { SearchPage } from "./pages/search-page.js";
import { slicePage } from "./utils/pagination.js";

type SearchKey = { type: "search"; keyword: string };
type NoteKey = { type: "note"; noteId: string };
type CapturedNote = { hit: SearchHit; seenAt: number };
type CompletedList =
  | { type: "search"; items: SearchHit[] }
  | { type: "comments"; items: RootComment[] }
  | { type: "replies"; items: Reply[] };
type CompletedLists = Map<string, { list: CompletedList; savedAt: number }>;

const noteLinkTtlMs = 30 * 60_000;
const maxNoteLinks = 4096;
const completedListTtlMs = 5 * 60_000;
const maxCompletedLists = 256;

function missingNote(): XiaohongshuError {
  return new XiaohongshuError("note_unavailable", "找不到可用的笔记卡片链接，请重新搜索该笔记。");
}

function imagePositions(images: Map<number, string[]>): { imageIndex: number }[] {
  return [...images.keys()].sort((left, right) => left - right).map(imageIndex => ({ imageIndex }));
}

function noteHit({ id, title, authorName, noteType, sourceLink }: SearchHit) {
  return { noteId: id, title, authorName, noteType, sourceLink };
}

function rootComment({ id, pictures, ...row }: RootRow): RootComment {
  return { ...row, rootCommentId: id, pictures: imagePositions(pictures) };
}

function reply({ id, pictures, ...row }: ReplyRow): Reply {
  return { ...row, replyId: id, pictures: imagePositions(pictures) };
}

export class BrowserXiaohongshuClient implements XiaohongshuOperations {
  private session?: {
    version: number;
    tabs: BrowserTabPool;
    notes: Map<string, CapturedNote>;
    completed: CompletedLists;
  };
  private closed = false;
  private readonly retired = new Set<Promise<void>>();

  constructor(
    private readonly browser: Pick<BrowserSession, "refresh" | "createTab">,
    private readonly config: AppConfig["pageCache"],
  ) {}

  async close(): Promise<void> {
    this.closed = true;
    if (this.session) this.retire(this.session.tabs);
    await Promise.all(this.retired);
  }

  async checkLogin(): Promise<LoginCheckResult> {
    const deadline = await this.begin();
    return this.activeSession().tabs.usePage("login", deadline, async tab => {
      try {
        const home = tab.getCurrentPage();
        if (!(home instanceof HomePage)) throw this.inactive();
        const account = await home.checkAccount(deadline);
        const homepageNote = account.status === "authenticated" ? await home.probeHomepageNote(deadline) : "skipped";
        return { ...account, homepageNote };
      } finally {
        await tab.close().catch(() => undefined);
      }
    });
  }

  async searchNotes(input: SearchNotesInput) {
    const deadline = await this.begin();
    const { notes, completed } = this.activeSession();
    const key = `search:${input.keyword}`;
    const cached = this.getCompleted(completed, key);
    if (cached?.list.type === "search") {
      const result = slicePage(cached.list.items, input);
      this.rememberNotes(notes, result.items, cached.savedAt);
      return { items: result.items.map(noteHit), page: result.page };
    }
    const result = await this.usePage({ type: "search", keyword: input.keyword }, deadline,
      search => search.listNotes(input, deadline));
    const seenAt = Date.now();
    this.rememberNotes(notes, result.items, seenAt);
    if (result.completed) this.saveCompleted(completed, key, { type: "search", items: result.completed }, seenAt);
    return { items: result.items.map(noteHit), page: result.page };
  }

  getNote(input: NoteLocation) {
    return this.withNote(input, async (note, deadline) => {
      const detail = await note.readDetail(deadline);
      return {
        noteId: input.noteId,
        title: detail.title,
        authorName: detail.authorName,
        noteType: detail.noteType,
        sourceLink: note.sourceLink,
        text: detail.text,
        images: imagePositions(detail.images),
      };
    });
  }

  async viewNoteImage(input: ViewNoteImageInput) {
    const { candidates, deadline } = await this.withNote(input, async (note, deadline) => {
      const detail = await note.readDetail(deadline);
      if (detail.albumLength !== null && input.imageIndex >= detail.albumLength) {
        throw new XiaohongshuError("image_index_out_of_range", "图片序号超出已确认的相册范围。");
      }
      return { candidates: detail.images.get(input.imageIndex), deadline };
    });
    return this.viewImage(candidates, deadline);
  }

  async listComments(input: ListCommentsInput) {
    const deadline = await this.begin();
    const { completed } = this.activeSession();
    const key = `comments:${input.noteId}`;
    const cached = this.getCompleted(completed, key);
    if (cached?.list.type === "comments") return slicePage(cached.list.items, input);
    const result = await this.usePage({ type: "note", noteId: input.noteId }, deadline,
      note => note.listComments(input, deadline));
    if (result.completed) {
      this.saveCompleted(completed, key, { type: "comments", items: result.completed.map(rootComment) });
    }
    return { items: result.items.map(rootComment), page: result.page };
  }

  async listCommentReplies(input: ListRepliesInput) {
    const deadline = await this.begin();
    const { completed } = this.activeSession();
    const key = `replies:${input.noteId}:${input.rootCommentId}`;
    const cached = this.getCompleted(completed, key);
    if (cached?.list.type === "replies") return slicePage(cached.list.items, input);
    const result = await this.usePage({ type: "note", noteId: input.noteId }, deadline,
      note => note.listReplies(input.rootCommentId, input, deadline));
    if (result.completed) {
      this.saveCompleted(completed, key, { type: "replies", items: result.completed.map(reply) });
    }
    return { items: result.items.map(reply), page: result.page };
  }

  async viewCommentImage(input: ViewCommentImageInput) {
    const { candidates, deadline } = await this.withNote(input, async (note, deadline) => {
      const comment = await note.findComment(input.rootCommentId, input.replyId, deadline);
      return { candidates: comment.pictures.get(input.imageIndex), deadline };
    });
    return this.viewImage(candidates, deadline);
  }

  private async begin() {
    const deadline = Date.now() + this.config.taskTimeoutSeconds * 1000;
    const version = await beforeDeadline(deadline, () => this.browser.refresh());
    remainingTime(deadline);
    if (this.closed) throw new XiaohongshuError("internal_error", "小红书服务已关闭。");
    if (this.session && this.session.version > version) throw this.inactive();
    if (!this.session || this.session.version !== version) {
      if (this.session) this.retire(this.session.tabs);
      this.session = {
        version,
        tabs: new BrowserTabPool(() => this.browser.createTab(version), this.config.maxPages, this.config.idleTtlMs),
        notes: new Map(),
        completed: new Map(),
      };
    }
    return deadline;
  }

  private retire(tabs: BrowserTabPool): void {
    const closing = tabs.close();
    this.retired.add(closing);
    void closing.finally(() => this.retired.delete(closing));
  }

  private activeSession() {
    if (this.closed || !this.session) throw this.inactive();
    return this.session;
  }

  private usePage<T>(key: SearchKey, deadline: number, work: (page: SearchPage) => Promise<T>): Promise<T>;
  private usePage<T>(key: NoteKey, deadline: number, work: (page: NotePage) => Promise<T>): Promise<T>;
  private usePage<T>(
    key: SearchKey | NoteKey, deadline: number,
    work: ((page: SearchPage) => Promise<T>) | ((page: NotePage) => Promise<T>),
  ): Promise<T> {
    const { tabs, notes } = this.activeSession();
    if (key.type === "search") {
      return tabs.usePage(`search:${key.keyword}`, deadline, async tab => {
        const current = tab.getCurrentPage();
        const page = current instanceof HomePage ? await current.search(key.keyword, deadline) : current;
        if (!(page instanceof SearchPage) || page.keyword !== key.keyword) throw this.inactive();
        return (work as (page: SearchPage) => Promise<T>)(page);
      });
    }
    return tabs.usePage(`note:${key.noteId}`, deadline, async tab => {
      const page = await this.notePage(tab, notes, key.noteId, deadline);
      return (work as (page: NotePage) => Promise<T>)(page);
    });
  }

  private async withNote<T>(input: NoteLocation, run: (note: NotePage, deadline: number) => Promise<T>): Promise<T> {
    const deadline = await this.begin();
    return this.usePage({ type: "note", noteId: input.noteId }, deadline, page => run(page, deadline));
  }

  private async notePage(tab: BrowserTab, notes: Map<string, CapturedNote>, noteId: string, deadline: number) {
    const page = tab.getCurrentPage();
    if (page instanceof NotePage && page.noteId === noteId) return page;
    if (!(page instanceof HomePage)) throw this.inactive();
    const captured = notes.get(noteId);
    if (!captured || Date.now() - captured.seenAt >= noteLinkTtlMs) {
      notes.delete(noteId);
      throw missingNote();
    }
    try {
      return await page.openNote(captured.hit, deadline);
    } catch (error) {
      if (!(error instanceof XiaohongshuError) || error.code !== "note_unavailable") throw error;
      if (notes.get(noteId) === captured) notes.delete(noteId);
      throw missingNote();
    }
  }

  private rememberNotes(notes: Map<string, CapturedNote>, hits: SearchHit[], seenAt: number): void {
    for (const hit of hits) {
      if (detailId(hit.originalHref) !== hit.id || Date.now() - seenAt >= noteLinkTtlMs ||
          (notes.get(hit.id)?.seenAt ?? 0) > seenAt) continue;
      notes.delete(hit.id);
      notes.set(hit.id, { hit, seenAt });
      if (notes.size > maxNoteLinks) {
        const oldest = notes.keys().next();
        if (!oldest.done) notes.delete(oldest.value);
      }
    }
  }

  private getCompleted(lists: CompletedLists, key: string) {
    const hit = lists.get(key);
    if (!hit) return;
    lists.delete(key);
    if (Date.now() - hit.savedAt >= completedListTtlMs) return;
    lists.set(key, hit);
    return hit;
  }

  private saveCompleted(lists: CompletedLists, key: string, list: CompletedList, savedAt = Date.now()): void {
    lists.delete(key);
    lists.set(key, { list, savedAt });
    if (lists.size > maxCompletedLists) {
      const oldest = lists.keys().next();
      if (!oldest.done) lists.delete(oldest.value);
    }
  }

  private viewImage(candidates: string[] | undefined, deadline: number) {
    return beforeDeadline(deadline, () => {
      if (!candidates?.length) throw new XiaohongshuError("image_index_unavailable", "无法定位该序号的图片。");
      return downloadImage(candidates, undefined, remainingTime(deadline));
    });
  }

  private inactive(): XiaohongshuError {
    return new XiaohongshuError("unknown_access_state", "浏览器页面已失效，请重新调用。");
  }
}
