import type { Page } from "playwright";
import { XiaohongshuError } from "../../../error/index.js";
import { openNote } from "./note-detail.js";
import { loadSearch, searchState, startSearch } from "./search-results.js";
import type { NoteTarget } from "../../types.js";

export async function openNoteWithRecovery(
  page: Page, note: NoteTarget, deadline: number,
) {
  try {
    return { detail: await openNote(page, note, deadline), recovered: false };
  } catch (error) {
    if (!(error instanceof XiaohongshuError) || error.code !== "note_unavailable" || !note.keyword) throw error;
  }

  const search = searchState(note.keyword, false);
  let batch = await startSearch(page, search, deadline);
  for (let step = 0; step <= 10; step++) {
    const found = batch.items.find(item => item.id === note.id);
    if (found) {
      return { detail: await openNote(page, { ...found, keyword: note.keyword }, deadline), recovered: true };
    }
    if (batch.end || step === 10) break;
    batch = await loadSearch(page, search, deadline);
  }
  throw new XiaohongshuError("note_unavailable", "重新搜索后未找到指定笔记。");
}
