import { z } from "zod";

export const imageIndex = z.number().int().nonnegative();
export const imagePosition = z.strictObject({ imageIndex });

export type ImageBlock = {
  type: "image";
  mimeType: string;
  data: string;
};
