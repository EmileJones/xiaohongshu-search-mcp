import { z } from "zod";

export const noteId = z.string().regex(/^[a-f0-9]{24}$/i).toLowerCase();
export const getNoteInput = z.strictObject({ noteId });
