import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { defineTool as registerTextTool } from "./tool.js";
import type { McpProvider, McpTool, ToolDefinition } from "../tool.js";
import {
  listCommentsInput, listRepliesInput, reply, rootComment, viewCommentImageInput,
} from "../../xiaohongshu/entity/comment.js";
import { loginCheckResult } from "../../xiaohongshu/entity/login.js";
import { getNoteInput, noteDetail, noteHit, searchNotesInput, viewNoteImageInput } from "../../xiaohongshu/entity/note.js";
import { pageResultSchema } from "../../xiaohongshu/entity/pagination.js";
import { mapError } from "../../xiaohongshu/error.js";
import type { XiaohongshuOperations } from "../../xiaohongshu/client.js";
import type { ImageBlock } from "../../xiaohongshu/types.js";

async function observeTool<Result>(name: string, execute: () => Promise<Result>): Promise<Result> {
  const started = performance.now();
  const report = (details: object) => process.stderr.write(JSON.stringify({
    tool: name, elapsedMs: Math.round(performance.now() - started), ...details,
  }) + "\n");
  try {
    const result = await execute();
    const count = result && typeof result === "object" && "items" in result && Array.isArray(result.items)
      ? result.items.length : undefined;
    const status = result && typeof result === "object" && "status" in result ? result.status : undefined;
    report({ count, status });
    return result;
  } catch (error) {
    report({ code: mapError(error).code });
    throw error;
  }
}

function defineTool<Input extends z.ZodObject, Output extends z.ZodObject>(
  definition: ToolDefinition<Input, Output>,
): McpTool {
  return registerTextTool({
    ...definition, mapError,
    execute: input => observeTool(definition.name, () => definition.execute(input)),
  });
}

function imageTool<Input extends z.ZodObject>(
  name: string, description: string, inputSchema: Input,
  execute: (input: z.output<Input>) => Promise<ImageBlock>,
): McpTool {
  return {
    name,
    register(server) {
      server.registerTool<z.ZodObject, z.ZodObject>(name, { description, inputSchema }, async (input): Promise<CallToolResult> => {
        try {
          return { content: [await observeTool(name, () => execute(input as z.output<Input>))] };
        } catch (error) {
          return { isError: true, content: [{ type: "text", text: JSON.stringify(mapError(error)) }] };
        }
      });
    },
  };
}

export class XiaohongshuMcpClient implements McpProvider {
  constructor(private readonly operations: XiaohongshuOperations) {}

  getTools(): readonly McpTool[] {
    return [
      defineTool({
        name: "xiaohongshu_check_login",
        description: "只读验证小红书账号会话，并探测发现页的一篇笔记是否可读。两项结果独立。",
        inputSchema: z.strictObject({}), outputSchema: loginCheckResult,
        execute: () => this.operations.checkLogin(),
      }),
      defineTool({
        name: "xiaohongshu_search_notes",
        description: "搜索小红书笔记并取得后续工具使用的 noteId。offset 从 0 开始，limit 默认 10。",
        inputSchema: searchNotesInput, outputSchema: pageResultSchema(noteHit),
        execute: input => this.operations.searchNotes(input),
      }),
      defineTool({
        name: "xiaohongshu_get_note",
        description: "使用搜索返回的 noteId 读取笔记正文和零基相册图片序号。",
        inputSchema: getNoteInput, outputSchema: noteDetail,
        execute: input => this.operations.getNote(input),
      }),
      imageTool("xiaohongshu_view_note_image", "查看指定笔记相册的一张图片，imageIndex 从 0 开始。",
        viewNoteImageInput, input => this.operations.viewNoteImage(input)),
      defineTool({
        name: "xiaohongshu_list_comments",
        description: "读取笔记的可见主评论、rootCommentId 和独立的评论图片序号。offset 从 0 开始，limit 默认 20。",
        inputSchema: listCommentsInput, outputSchema: pageResultSchema(rootComment),
        execute: input => this.operations.listComments(input),
      }),
      defineTool({
        name: "xiaohongshu_list_comment_replies",
        description: "按 rootCommentId 读取指定主评论的楼中楼，返回 replyId 和独立图片序号。offset 从 0 开始，limit 默认 20。",
        inputSchema: listRepliesInput, outputSchema: pageResultSchema(reply),
        execute: input => this.operations.listCommentReplies(input),
      }),
      imageTool("xiaohongshu_view_comment_image", "用 rootCommentId 查看主评论配图。查看该楼内的回复配图时，再传 replyId。imageIndex 从 0 开始。",
        viewCommentImageInput, input => this.operations.viewCommentImage(input)),
    ];
  }
}
