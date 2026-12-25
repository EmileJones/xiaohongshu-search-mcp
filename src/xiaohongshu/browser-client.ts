import { beforeDeadline } from "../browser/deadline.js";
import type { BrowserSession } from "../browser/session.js";
import type { AppConfig } from "../config/types.js";
import type { BrowserTab } from "./browser-tab.js";
import { BrowserTabPool } from "./browser-tab-pool.js";
import type { ListCommentsInput, ListRepliesInput, ViewCommentImageInput } from "./entity/comment.js";
import type { LoginCheckResult } from "./entity/login.js";
import type { NoteLocation, SearchNotesInput, ViewNoteImageInput } from "./entity/note.js";
import { remainingTime, XiaohongshuError } from "./error.js";
import type { XiaohongshuOperations } from "./operations.js";
import { downloadImage } from "./operations/image.js";
import { HomePage } from "./pages/home-page.js";
import { NotePage } from "./pages/note-page.js";
import { SearchPage } from "./pages/search-page.js";

function imagePositions(images: Map<number, string[]>): { imageIndex: number }[] {
  return [...images.keys()].sort((left, right) => left - right).map(imageIndex => ({ imageIndex }));
}

export class BrowserXiaohongshuClient implements XiaohongshuOperations {
  private session?: { version: number; tabs: BrowserTabPool };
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
    const { tabs, deadline } = await this.begin();
    return tabs.use("login", deadline, async tab => {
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
    const { tabs, deadline } = await this.begin();
    return tabs.use(this.searchKey(input.keyword), deadline, async tab => {
      const search = await this.searchPage(tab, input.keyword, deadline);
      const result = await search.listNotes(input, deadline);
      return {
        items: result.items.map(({ id, title, authorName, noteType, sourceLink }) =>
          ({ noteId: id, title, authorName, noteType, sourceLink })),
        page: result.page,
      };
    });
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

  listComments(input: ListCommentsInput) {
    return this.withNote(input, async (note, deadline) => {
      const result = await note.listComments(input, deadline);
      return {
        items: result.items.map(({ id, pictures, ...row }) =>
          ({ ...row, rootCommentId: id, pictures: imagePositions(pictures) })),
        page: result.page,
      };
    });
  }

  listCommentReplies(input: ListRepliesInput) {
    return this.withNote(input, async (note, deadline) => {
      const result = await note.listReplies(input.rootCommentId, input, deadline);
      return {
        items: result.items.map(({ id, pictures, ...row }) =>
          ({ ...row, replyId: id, pictures: imagePositions(pictures) })),
        page: result.page,
      };
    });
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
      };
    }
    return { tabs: this.session.tabs, deadline };
  }

  private retire(tabs: BrowserTabPool): void {
    const closing = tabs.close();
    this.retired.add(closing);
    void closing.finally(() => this.retired.delete(closing));
  }

  private searchKey(keyword: string): string {
    return `search:${keyword}`;
  }

  private searchPage(tab: BrowserTab, keyword: string, deadline: number): Promise<SearchPage> {
    const current = tab.getCurrentPage();
    if (current instanceof SearchPage) return Promise.resolve(current);
    if (current instanceof HomePage) return current.search(keyword, deadline);
    if (current instanceof NotePage) return current.backToSearch(deadline);
    throw this.inactive();
  }

  private async withNote<T>(input: NoteLocation, run: (note: NotePage, deadline: number) => Promise<T>): Promise<T> {
    const { tabs, deadline } = await this.begin();
    return tabs.use(this.searchKey(input.keyword), deadline, async tab => {
      const current = tab.getCurrentPage();
      const note = current instanceof NotePage && current.noteId === input.noteId ? current :
        await (await this.searchPage(tab, input.keyword, deadline)).openNote(input.noteId, deadline);
      return run(note, deadline);
    });
  }

  private viewImage(candidates: string[] | undefined, deadline: number) {
    if (!candidates?.length) throw new XiaohongshuError("image_index_unavailable", "无法定位该序号的图片。");
    return beforeDeadline(deadline, () => downloadImage(candidates, undefined, remainingTime(deadline)));
  }

  private inactive(): XiaohongshuError {
    return new XiaohongshuError("unknown_access_state", "浏览器页面已失效，请重新调用。");
  }
}
