# 小红书搜索 MCP

用 Playwright Chromium 通过小红书官网搜索笔记，读取正文、相册、主评论和楼中楼。文本工具提供从 0 开始的图片序号，需要查看时再调用单图工具。

## 安装与登录

需要 Node.js 24 或更高版本。

```sh
npm ci
npm run browser:install
npm run build
```

Linux 缺少 Chromium 系统库时，运行 `npx playwright install-deps chromium`。

有桌面环境时运行 `npm run login`。无桌面环境可运行 `npm run login:qrcode` 或 `npm run login:qrcode:image`，用小红书 App 扫码并确认。登录 CLI 使用新浏览器上下文复验后保存快照。默认路径为 `.xiaohongshu-profile/storage-state.json`。运行 `npm run login:check` 可以验证现有会话。

## 启动

- Streamable HTTP 默认运行在 `http://127.0.0.1:3001/mcp`。启动命令为 `npm start`。
- stdio 使用 `XIAOHONGSHU_TRANSPORT=stdio node dist/index.js`。从其他目录配置 MCP 客户端时，使用 `dist/index.js` 的绝对路径。

可通过环境变量配置服务，或在项目根目录创建本地 `config.json`。环境变量优先。

| 环境变量 | 配置文件字段 | 默认 |
| --- | --- | --- |
| `XIAOHONGSHU_TRANSPORT` | `server.transport` | `http` |
| `XIAOHONGSHU_HTTP_HOST` | `server.host` | `127.0.0.1` |
| `XIAOHONGSHU_HTTP_PORT` | `server.port` | `3001` |
| `XIAOHONGSHU_API_KEY` | `server.apiKey` | 可选，设置后 HTTP 需要 Bearer 认证 |
| `XIAOHONGSHU_PROFILE` | `browser.profileDir` | `.xiaohongshu-profile` |
| `XIAOHONGSHU_HEADED` | `browser.headed` | 无头模式，设为 `1` 启用窗口 |
| `XIAOHONGSHU_LOGIN_TIMEOUT_MS` | `login.timeoutMs` | `60000` |
| `XIAOHONGSHU_MAX_PAGES` | `pageCache.maxPages` | `6` |
| `XIAOHONGSHU_PAGE_IDLE_TTL_MS` | `pageCache.idleTtlMs` | `300000` |
| `XIAOHONGSHU_BROWSER_TASK_TIMEOUT_SECONDS` | `pageCache.taskTimeoutSeconds` | `45` |

`XIAOHONGSHU_CONFIG` 可以指定配置文件位置。配置文件中的相对资料目录以该文件所在目录为基准。HTTP 入口拒绝带 Origin 的请求。

## 工具

| 工具 | 参数 | 返回 |
| --- | --- | --- |
| `xiaohongshu_check_login` | 无 | 账号会话 `status`、说明 `message` 和首页笔记探测 `homepageNote` |
| `xiaohongshu_search_notes` | `keyword`、可选 `offset`、`limit` | 笔记摘要与 `noteId` |
| `xiaohongshu_get_note` | `noteId` | 正文与相册索引 |
| `xiaohongshu_view_note_image` | `noteId`、`imageIndex` | 单张相册图片 |
| `xiaohongshu_list_comments` | `noteId`、可选 `offset`、`limit` | 主评论、`rootCommentId` 与配图索引 |
| `xiaohongshu_list_comment_replies` | `noteId`、`rootCommentId`、可选 `offset`、`limit` | 该主评论的回复、`replyId` 与配图索引 |
| `xiaohongshu_view_comment_image` | `noteId`、`rootCommentId`、`imageIndex`、可选 `replyId` | 省略 `replyId` 时取主评论配图，提供时取该楼内的回复配图 |

搜索后使用结果中的 `noteId` 打开笔记。标签页回收后，服务用该会话保存的原始卡片链接打开笔记。若链接缺失、过期或无法打开，工具返回 `note_unavailable`，重新搜索可更新链接。`sourceLink` 用于标注来源。

评论 ID 按所属笔记定位，回复 ID 还须属于指定的主评论。目标评论在对应范围内找不到时，工具返回 `comment_unavailable`。

旧版客户端需改用业务 ID 参数。`noteRef` 改为 `noteId`，`rootCommentRef` 改为 `rootCommentId`，`commentRef` 改为 `rootCommentId` 和可选 `replyId`。

列表的 `page.hasMore` 为 `true` 时，可用当前 `offset` 加上返回条数继续读取。账号状态与首页笔记探测独立。`homepageNote` 为 `readable` 表示实测可读，`unavailable` 表示官网有明确限制或目标不可用，`skipped` 表示未确认账号登录，`unknown` 表示未找到可用卡片或观测不足。

网页确认末尾后，服务可在同一登录会话内复用完整的搜索结果、主评论和回复列表。列表快照最多保留 5 分钟，同一会话内最多缓存 256 份，也可在浏览器标签页回收后继续分页。

## 开发检查

```sh
npm run check
npm test
```
