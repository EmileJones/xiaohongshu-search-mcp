import type { PageQuery, PageResult } from "../../entity/pagination.js";
import { remainingTime, XiaohongshuError } from "../../error/index.js";
import type { Batch } from "../types.js";

const partialCodes = new Set([
  "timeout", "unknown_access_state", "login_required", "verification_required", "access_restricted", "rate_limited",
]);

export interface ListState<T> {
  entries: Map<string, T>;
  end: boolean;
}

export function appendBatch<T extends { id: string }>(list: ListState<T>, batch: Batch<T>): number {
  const count = list.entries.size;
  for (const item of batch.items) list.entries.set(item.id, item);
  list.end ||= batch.end;
  return list.entries.size - count;
}

export function slicePage<T>(items: readonly T[], query: PageQuery): PageResult<T> {
  const endIndex = query.offset + query.limit;
  return { items: items.slice(query.offset, endIndex), page: { hasMore: items.length > endIndex } };
}

export async function readList<T extends { id: string }>(
  list: ListState<T>,
  query: PageQuery,
  initial: (() => Promise<Batch<T>>) | undefined,
  advance: () => Promise<Batch<T>>,
  deadline: number,
): Promise<PageResult<T> & { completed?: T[] }> {
  const endIndex = query.offset + query.limit;
  try {
    if (initial) appendBatch(list, await initial());
    let noProgress = 0;
    for (let step = 0; !list.end && list.entries.size <= endIndex && step < 10; step++) {
      remainingTime(deadline);
      const batch = await advance();
      noProgress = appendBatch(list, batch) || batch.advanced ? 0 : noProgress + 1;
      if (noProgress >= 2) break;
    }
  } catch (error) {
    if (!list.entries.size || !(error instanceof XiaohongshuError) || !partialCodes.has(error.code)) throw error;
    return slicePage([...list.entries.values()], query);
  }
  const entries = [...list.entries.values()];
  return { ...slicePage(entries, query), ...(list.end ? { completed: entries } : {}) };
}
