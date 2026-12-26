import type { Reply, RootComment } from "../../entity/comment.js";
import type { SearchHit } from "../pages/impl/search-results.js";

export type CompletedList =
  | { type: "search"; items: SearchHit[] }
  | { type: "comments"; items: RootComment[] }
  | { type: "replies"; items: Reply[] };
export type CompletedLists = Map<string, { list: CompletedList; savedAt: number }>;
