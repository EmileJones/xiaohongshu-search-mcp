import type { ListCommentsInput, ListRepliesInput, Reply, RootComment, ViewCommentImageInput } from "./entity/comment.js";
import type { LoginCheckResult } from "./entity/login.js";
import type { NoteDetail, NoteHit, NoteLocation, SearchNotesInput, ViewNoteImageInput } from "./entity/note.js";
import type { PageResult } from "./entity/pagination.js";
import type { ImageBlock } from "./entity/image.js";

export interface XiaohongshuOperations {
  checkLogin(): Promise<LoginCheckResult>;
  searchNotes(input: SearchNotesInput): Promise<PageResult<NoteHit>>;
  getNote(input: NoteLocation): Promise<NoteDetail>;
  viewNoteImage(input: ViewNoteImageInput): Promise<ImageBlock>;
  listComments(input: ListCommentsInput): Promise<PageResult<RootComment>>;
  listCommentReplies(input: ListRepliesInput): Promise<PageResult<Reply>>;
  viewCommentImage(input: ViewCommentImageInput): Promise<ImageBlock>;
}
