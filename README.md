# 小红书 MCP

这是一个把小红书接入 MCP 客户端的只读服务。你可以让助手按关键词查找笔记，打开选中的笔记阅读正文，继续查看评论和楼中楼，或者按序号打开一张相册图片或评论配图。

> **登录验证码**：小红书有时会在扫码后要求输入验证码。终端二维码和二维码图片登录目前没有适配这一步。遇到验证码时，请改用 [noVNC 图形界面登录](#novnc-login)，在网页上手动完成验证。后续有需要时再适配扫码模式的验证码输入。

[快速开始](#快速开始) · [Docker](#docker) · [工具列表](#工具列表) · [可选配置](#可选配置)

## 快速开始

**先登录小红书，再启动服务，然后在 MCP 客户端中连接。** 可以在本机运行，也可以直接使用 [Docker 镜像](#docker)。

### 1. 安装和构建

在项目目录使用 Node.js 24 或更高版本运行。

```bash
npm ci
npm run browser:install
npm run build
```

Linux 缺少 Chromium 系统库时，运行 `npx playwright install-deps chromium`。

### 2. 登录小红书

- `npm run login` 打开 Chromium，在网页中完成登录。
- `npm run login:qrcode` 在终端显示二维码，用小红书 App 扫码并确认。
- `npm run login:qrcode:image` 生成二维码 PNG，并输出 `QR_CODE_PATH`。请在命令仍运行时查看该图片。二维码更新时，脚本会替换图片并再次输出路径。

登录成功后，服务会保存会话，供后续启动使用。可用 `npm run login:check` 检查登录状态。会话失效时重新登录即可，运行中的服务会在下一次工具调用时加载新会话。

### 3. 连接 MCP 客户端

```bash
npm start
```

在 MCP 客户端中添加 Streamable HTTP 地址 `http://127.0.0.1:3001/mcp`。连接后，可以先试一句「帮我搜索小红书上关于手冲咖啡的笔记」。

使用 stdio 的客户端可以配置以下启动命令，将路径替换为本机的绝对路径。

```json
{
  "mcpServers": {
    "xiaohongshu-search": {
      "command": "node",
      "args": ["/absolute/path/to/xiaohongshu-search/dist/index.js"],
      "env": { "XIAOHONGSHU_TRANSPORT": "stdio" }
    }
  }
}
```

## Docker

### 1. 准备镜像

拉取服务镜像并创建登录资料卷。使用 noVNC 登录时，再拉取 noVNC 镜像。

```bash
docker pull ghcr.io/emilejones/xiaohongshu-search-mcp:latest
docker volume create xiaohongshu-mcp-profile
```

固定版本时，可将 `latest` 替换为 [GitHub Release](https://github.com/EmileJones/xiaohongshu-search-mcp/releases) 中的服务镜像标签。

### 2. 在容器中登录

任选下面一种方式。登录容器会把登录状态保存到同一个数据卷。

<details>
<summary>方式 A · 终端扫码</summary>

```bash
docker run --rm -it --init --shm-size=512m \
  --mount type=volume,source=xiaohongshu-mcp-profile,target=/var/lib/xiaohongshu-mcp \
  ghcr.io/emilejones/xiaohongshu-search-mcp:latest node dist/login/index.js --qrcode
```

看到二维码后，用小红书 App 扫码并确认。

</details>

<details>
<summary>方式 B · 复制二维码 PNG</summary>

```bash
docker run --rm --name xiaohongshu-qr-login --init --shm-size=512m \
  --mount type=volume,source=xiaohongshu-mcp-profile,target=/var/lib/xiaohongshu-mcp \
  ghcr.io/emilejones/xiaohongshu-search-mcp:latest node dist/login/index.js --qrcode-image
```

看到 `QR_CODE_PATH` 后，在另一个终端复制 PNG。二维码刷新后可再次复制，扫码后删除宿主机上的副本。

```bash
docker cp "xiaohongshu-qr-login:<QR_CODE_PATH 的值>" ./xiaohongshu-login.png
```

</details>

<a id="novnc-login"></a>

<details>
<summary>方式 C · 通过 noVNC 登录</summary>

```bash
docker pull ghcr.io/emilejones/xiaohongshu-search-mcp:novnc
docker run --rm --init --shm-size=512m \
  -p 127.0.0.1:6080:6080 \
  --mount type=volume,source=xiaohongshu-mcp-profile,target=/var/lib/xiaohongshu-mcp \
  ghcr.io/emilejones/xiaohongshu-search-mcp:novnc
```

看到 `noVNC is ready` 后，打开 `http://127.0.0.1:6080/vnc.html`，点击 **Connect**，在 Chromium 中完成登录。保存快照后容器退出。

如果 Docker 在远程主机运行，先在本机建立 SSH 转发。

```bash
ssh -N -L 6080:127.0.0.1:6080 user@docker-host
```

</details>

### 3. 启动服务

服务容器只读挂载同一个数据卷，在宿主机回环地址提供 Streamable HTTP。

```bash
docker run -d --name xiaohongshu-mcp --init --shm-size=512m \
  -p 127.0.0.1:3001:3001 \
  --mount type=volume,source=xiaohongshu-mcp-profile,target=/var/lib/xiaohongshu-mcp,readonly \
  ghcr.io/emilejones/xiaohongshu-search-mcp:latest
```

从 Docker 宿主机连接 `http://127.0.0.1:3001/mcp`。如需传入宿主机已设置的密钥，可在 `docker run` 中加入 `-e XIAOHONGSHU_API_KEY`。

## 工具列表

| 工具 | 必填参数 | 可选参数 | 返回内容 |
| --- | --- | --- | --- |
| `xiaohongshu_check_login` | 无 | 无 | 账户状态、说明和首页笔记可读性 |
| `xiaohongshu_search_notes` | `keyword` | `offset`、`limit` | 笔记摘要和 `noteId` |
| `xiaohongshu_get_note` | `noteId` | 无 | 正文、来源链接、有序相册索引、可见主评论（默认最多 5 条）和 `hasMoreComments` |
| `xiaohongshu_view_note_image` | `noteId`、`imageIndex` | 无 | 单张相册图片 |
| `xiaohongshu_list_comments` | `noteId` | `offset`、`limit` | 主评论、`rootCommentId` 和配图索引 |
| `xiaohongshu_list_comment_replies` | `noteId`、`rootCommentId` | `offset`、`limit` | 指定主评论下的回复、`replyId` 和配图索引 |
| `xiaohongshu_view_comment_image` | `noteId`、`rootCommentId`、`imageIndex` | `replyId` | 指定主评论或回复的一张配图 |

先搜索，再用返回的 `noteId` 查看笔记或评论。用 `rootCommentId` 查看该评论下的回复，查看回复配图时再带上 `replyId`。如果笔记提示不可用，可以重新搜索后再试。

笔记详情的 `comments` 默认返回前 5 条可见主评论，可通过服务配置的 `note.commentLimit` 调整上限。`hasMoreComments` 为 `true` 时，可调用 `xiaohongshu_list_comments`，将 `offset` 设为本次返回的评论条数，继续读取。

列表的 `offset` 和图片的 `imageIndex` 都从 0 开始。列表每次可取 1–50 条，搜索默认 10 条，评论和回复默认 20 条。返回 `page.hasMore: true` 时，可以把当前 `offset` 加上返回条数继续读取。

## 可选配置

可以在项目根目录创建本地 `config.json`，也可通过 `XIAOHONGSHU_CONFIG` 指定其他 JSON 文件。相对资料目录以配置文件所在目录为基准。优先级为 **环境变量 > JSON 文件 > 内置默认值**。服务在启动时读取配置。下面的示例将本机端口设为 3100，并让笔记详情最多返回 10 条主评论。

```json
{
  "server": { "port": 3100 },
  "note": { "commentLimit": 10 }
}
```

| 配置文件字段 | 默认值 | 环境变量覆盖 |
| --- | --- | --- |
| `server.transport` | `"http"` | `XIAOHONGSHU_TRANSPORT` |
| `server.host` | `"127.0.0.1"`，容器内为 `"0.0.0.0"` | `XIAOHONGSHU_HTTP_HOST` |
| `server.port` | `3001` | `XIAOHONGSHU_HTTP_PORT` |
| `server.apiKey` | 未设置，启用后 HTTP 需要 Bearer 认证 | `XIAOHONGSHU_API_KEY` |
| `browser.profileDir` | `.xiaohongshu-profile`，容器内为 `/var/lib/xiaohongshu-mcp` | `XIAOHONGSHU_PROFILE` |
| `browser.headed` | `false` | `XIAOHONGSHU_HEADED`，设为 `1` 启用窗口 |
| `login.timeoutMs` | `60000` | `XIAOHONGSHU_LOGIN_TIMEOUT_MS` |
| `note.commentLimit` | `5`，允许 1–50 的整数 | `XIAOHONGSHU_NOTE_COMMENT_LIMIT` |
| `pageCache.maxPages` | `6` | `XIAOHONGSHU_MAX_PAGES` |
| `pageCache.idleTtlMs` | `300000` | `XIAOHONGSHU_PAGE_IDLE_TTL_MS` |
| `pageCache.taskTimeoutSeconds` | `45` | `XIAOHONGSHU_BROWSER_TASK_TIMEOUT_SECONDS` |

在 Docker 中使用配置文件时，可在启动命令中加入 `--mount "type=bind,source=$PWD/config.json,target=/app/config.json,readonly"`。

开启 HTTP 认证后，在 MCP 客户端配置 `Authorization: Bearer <你的密钥>`。登录状态保存在 `.xiaohongshu-profile/storage-state.json`，请和本地密钥一起妥善保存。
