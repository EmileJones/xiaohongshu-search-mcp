import { z } from "zod";
import { imageIndex, imagePosition } from "./image.js";
import { getNoteInput } from "./note-location.js";
import { limit, offset } from "./pagination.js";

const commentId = z.string().regex(/^[a-z\d_-]{1,128}$/i);

export const listCommentsInput = getNoteInput.extend({
  offset,
  limit: limit.optional().default(20),
});
export const listRepliesInput = listCommentsInput.extend({ rootCommentId: commentId });
export const viewCommentImageInput = getNoteInput.extend({
  rootCommentId: commentId,
  replyId: commentId.optional(),
  imageIndex,
});

const nullableName = z.string().nullable();
const nullableCount = z.number().int().nonnegative().nullable();
const comment = z.strictObject({
  authorName: nullableName,
  text: z.string().nullable(),
  postedAt: z.iso.datetime().nullable(),
  likeCount: nullableCount,
  pictures: z.array(imagePosition),
});
export const rootComment = comment.extend({ rootCommentId: commentId, replyCount: nullableCount });
export const reply = comment.extend({ replyId: commentId, replyToAuthorName: nullableName });

export type ListCommentsInput = z.infer<typeof listCommentsInput>;
export type ListRepliesInput = z.infer<typeof listRepliesInput>;
export type ViewCommentImageInput = z.infer<typeof viewCommentImageInput>;
export type RootComment = z.infer<typeof rootComment>;
export type Reply = z.infer<typeof reply>;
