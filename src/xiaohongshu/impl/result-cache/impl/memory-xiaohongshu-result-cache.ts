import type { CompletedList, CompletedLists } from "../result-cache.js";

const completedListTtlMs = 5 * 60_000;
const maxCompletedLists = 256;

export function getCompleted(lists: CompletedLists, key: string) {
  const hit = lists.get(key);
  if (!hit) return;
  lists.delete(key);
  if (Date.now() - hit.savedAt >= completedListTtlMs) return;
  lists.set(key, hit);
  return hit;
}

export function saveCompleted(lists: CompletedLists, key: string, list: CompletedList, savedAt = Date.now()): void {
  lists.delete(key);
  lists.set(key, { list, savedAt });
  if (lists.size > maxCompletedLists) {
    const oldest = lists.keys().next();
    if (!oldest.done) lists.delete(oldest.value);
  }
}
