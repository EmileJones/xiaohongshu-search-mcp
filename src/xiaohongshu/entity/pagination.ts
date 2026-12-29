import { z } from "zod";

export const offset = z.number().int().nonnegative().optional().default(0);
export const maxPageSize = 50;
export const limit = z.number().int().min(1).max(maxPageSize);

export interface PageQuery {
  offset: number;
  limit: number;
}

export interface PageResult<Item> {
  items: Item[];
  page: { hasMore: boolean };
}

export const pageResultSchema = <Item extends z.ZodType>(item: Item) => z.strictObject({
  items: z.array(item),
  page: z.strictObject({ hasMore: z.boolean() }),
});
