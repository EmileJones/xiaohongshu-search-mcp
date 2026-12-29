import { z } from "zod";
import { rootComment } from "./comment.js";
import { imageIndex, imagePosition } from "./image.js";
import { getNoteInput, noteId } from "./note-location.js";
import { limit, maxPageSize, offset } from "./pagination.js";

export { getNoteInput } from "./note-location.js";

const keyword = z.string().trim().refine(word => {
  const length = Array.from(word).length;
  return length >= 1 && length <= 200;
});

export const searchNotesInput = z.strictObject({
  keyword,
  offset,
  limit: limit.optional().default(10),
});
export const viewNoteImageInput = getNoteInput.extend({ imageIndex });
export const noteHit = z.strictObject({
  noteId,
  title: z.string().nullable(),
  authorName: z.string().nullable(),
  noteType: z.enum(["image", "video", "unknown"]),
  sourceLink: z.url(),
});
export const noteDetail = noteHit.omit({ noteType: true }).extend({
  text: z.string().nullable(),
  images: z.array(imagePosition),
  comments: z.array(rootComment).max(maxPageSize),
  hasMoreComments: z.boolean(),
});

export type NoteHit = z.infer<typeof noteHit>;
export type NoteDetail = z.infer<typeof noteDetail>;
export type NoteLocation = z.infer<typeof getNoteInput>;
export type SearchNotesInput = z.infer<typeof searchNotesInput>;
export type ViewNoteImageInput = z.infer<typeof viewNoteImageInput>;
