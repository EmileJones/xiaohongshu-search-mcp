import { z } from "zod";
import { limit, offset } from "./pagination.js";

const keyword = z.string().trim().refine(word => {
  const length = Array.from(word).length;
  return length >= 1 && length <= 200;
});
const noteId = z.string().regex(/^[a-f0-9]{24}$/i).toLowerCase();
export const imageIndex = z.number().int().nonnegative();
export const imagePosition = z.strictObject({ imageIndex });

export const searchNotesInput = z.strictObject({
  keyword,
  offset,
  limit: limit.optional().default(10),
});
export const getNoteInput = z.strictObject({ keyword, noteId });
export const viewNoteImageInput = getNoteInput.extend({ imageIndex });
export const noteHit = z.strictObject({
  noteId,
  title: z.string().nullable(),
  authorName: z.string().nullable(),
  noteType: z.enum(["image", "video", "unknown"]),
  sourceLink: z.url(),
});
export const noteDetail = noteHit.extend({
  text: z.string().nullable(),
  images: z.array(imagePosition),
});

export type NoteHit = z.infer<typeof noteHit>;
export type NoteDetail = z.infer<typeof noteDetail>;
export type NoteLocation = z.infer<typeof getNoteInput>;
export type SearchNotesInput = z.infer<typeof searchNotesInput>;
export type ViewNoteImageInput = z.infer<typeof viewNoteImageInput>;
