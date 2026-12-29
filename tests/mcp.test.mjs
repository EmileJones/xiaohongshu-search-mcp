import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../dist/mcp/impl/server.js";
import { XiaohongshuError } from "../dist/xiaohongshu/error/index.js";
import { XiaohongshuMcpClient } from "../dist/mcp/impl/xiaohongshu-tools.js";

test("MCP provider validates inputs and exposes the seven documented result shapes", async t => {
  const received = [];
  const image = { type: "image", mimeType: "image/png", data: "YWJj" };
  const noteId = "0123456789abcdef01234567";
  const location = { noteId };
  const rootCommentId = "root-1";
  const replyId = "reply-1";
  const note = { noteId, title: null, authorName: null, sourceLink: "https://www.xiaohongshu.com/explore/" + noteId };
  const comment = { authorName: null, text: null, postedAt: null, likeCount: 0, pictures: [{ imageIndex: 0 }] };
  const root = { ...comment, rootCommentId, replyCount: 1 };
  const preview = Array.from({ length: 7 }, (_, index) => ({ ...root, rootCommentId: `root-${index + 1}` }));
  const reply = { ...comment, replyId, replyToAuthorName: null };
  const login = { status: "authenticated", message: "已登录", homepageNote: "unavailable" };
  const operations = {
    checkLogin: async () => login,
    searchNotes: async input => {
      received.push(input);
      return { items: [{ ...note, noteType: "image" }], page: { hasMore: true } };
    },
    getNote: async input => {
      if (input.noteId !== noteId) throw new XiaohongshuError("note_unavailable", "找不到目标笔记。");
      received.push(input);
      return { ...note, text: "笔记正文", images: [{ imageIndex: 0 }], comments: preview, hasMoreComments: true };
    },
    viewNoteImage: async input => {
      received.push(input);
      return image;
    },
    listComments: async input => {
      received.push(input);
      return { items: [root], page: { hasMore: false } };
    },
    listCommentReplies: async input => {
      received.push(input);
      return { items: [reply], page: { hasMore: false } };
    },
    viewCommentImage: async input => {
      received.push(input);
      return image;
    },
  };
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer([new XiaohongshuMcpClient(operations)]);
  const client = new Client({ name: "test", version: "1.0.0" });
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), [
    "xiaohongshu_check_login", "xiaohongshu_search_notes", "xiaohongshu_get_note", "xiaohongshu_view_note_image",
    "xiaohongshu_list_comments", "xiaohongshu_list_comment_replies", "xiaohongshu_view_comment_image",
  ]);
  const call = (tool, args = {}) => client.callTool({ name: "xiaohongshu_" + tool, arguments: args });
  assert.deepEqual((await call("check_login")).structuredContent, login);
  const search = await call("search_notes", { keyword: " 咖啡 " });
  assert.deepEqual(search.structuredContent, { items: [{ ...note, noteType: "image" }], page: { hasMore: true } });
  assert.deepEqual(JSON.parse(search.content[0].text), search.structuredContent);
  const detail = await call("get_note", { ...location, noteId: noteId.toUpperCase() });
  assert.deepEqual(detail.structuredContent, {
    ...note, text: "笔记正文", images: [{ imageIndex: 0 }], comments: preview, hasMoreComments: true,
  });
  assert.deepEqual(JSON.parse(detail.content[0].text), detail.structuredContent);
  const detailTool = tools.find(tool => tool.name === "xiaohongshu_get_note");
  assert.deepEqual(Object.keys(detailTool.inputSchema.properties), ["noteId"]);
  assert.equal("noteType" in detailTool.outputSchema.properties, false);
  assert.equal(detailTool.outputSchema.properties.comments.maxItems, 50);
  const comments = await call("list_comments", location);
  assert.deepEqual(comments.structuredContent, { items: [root], page: { hasMore: false } });
  const replies = await call("list_comment_replies", { ...location, rootCommentId });
  assert.deepEqual(replies.structuredContent, { items: [reply], page: { hasMore: false } });
  const unavailable = await call("get_note", { ...location, noteId: "a".repeat(24) });
  assert.equal(unavailable.isError, true);
  assert.equal(JSON.parse(unavailable.content[0].text).code, "note_unavailable");
  assert.deepEqual(await call("view_note_image", { ...location, imageIndex: 0 }), { content: [image] });
  assert.deepEqual(await call("view_comment_image", { ...location, rootCommentId, imageIndex: 0 }), { content: [image] });
  assert.deepEqual(await call("view_comment_image", { ...location, rootCommentId, replyId, imageIndex: 0 }), { content: [image] });

  for (const [tool, args] of [
    ["get_note", { noteRef: "expired" }],
    ["get_note", { ...location, keyword: "咖啡" }],
    ["get_note", { ...location, noteRef: "expired" }],
    ["get_note", { ...location, includeComments: false }],
    ["get_note", { ...location, commentLimit: 1 }],
    ["get_note", { ...location, limit: 1 }],
    ["get_note", { ...location, offset: 5 }],
    ["list_comment_replies", { ...location, rootCommentRef: "expired" }],
    ["view_comment_image", { ...location, commentRef: "expired", imageIndex: 0 }],
    ["view_comment_image", { ...location, replyId, imageIndex: 0 }],
    ["view_note_image", { ...location, imageIndex: -1 }],
    ["search_notes", { keyword: "咖啡", limit: 51 }],
    ["search_notes", { keyword: "咖啡", stopReason: "end" }],
  ]) {
    assert.equal((await call(tool, args)).isError, true, tool);
  }
  assert.deepEqual(received, [
    { keyword: "咖啡", offset: 0, limit: 10 },
    location,
    { ...location, offset: 0, limit: 20 },
    { ...location, rootCommentId, offset: 0, limit: 20 },
    { ...location, imageIndex: 0 },
    { ...location, rootCommentId, imageIndex: 0 },
    { ...location, rootCommentId, replyId, imageIndex: 0 },
  ]);
});
