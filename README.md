# 小红书 MCP

让 MCP 客户端搜索小红书笔记，阅读正文、相册、评论和楼中楼，并按序号查看单张图片。服务通过 Playwright 驱动 Chromium，默认无头运行，支持 `stdio` 和 Streamable HTTP。七个工具均为只读。

[快速开始](#快速开始) · [Docker](#docker) · [工具列表](#工具列表) · [可选配置](#可选配置) · [开发与发布](#开发与发布)

## 快速开始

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

登录脚本会用新浏览器上下文复验会话，再保存至 `.xiaohongshu-profile/storage-state.json`。默认等待 60 秒。超时或取消时保留原有快照，脚本会清理本次生成的二维码。运行 `npm run login:check` 可检查现有快照。重新登录并保存快照后，运行中的服务会在下一次工具调用时加载新会话。

### 3. 连接 MCP 客户端

运行 `npm start` 后，在客户端添加 Streamable HTTP 地址 `http://127.0.0.1:3001/mcp`。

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

MCP 握手中的机器名为 `xiaohongshu-search`，显示名为「小红书 MCP」。

## Docker

### 1. 准备镜像

从源码构建，按需构建 noVNC 镜像。

```bash
docker build --target mcp -t xiaohongshu-mcp:local .
docker build --target novnc -t xiaohongshu-mcp:novnc .
docker volume create xiaohongshu-mcp-profile
```

GitHub 仓库发布首个正式版本后，也可以从该仓库的 GHCR 包拉取镜像。镜像路径为 `ghcr.io/<owner>/<repository>`，使用小写。服务镜像使用 `latest` 或版本号，例如 `0.1.0`，noVNC 镜像使用 `novnc` 或 `novnc-0.1.0`。使用发布镜像时，将下文的本地镜像名换成对应的 GHCR 镜像名。

### 2. 在容器中登录

任选下面一种方式。登录容器会将通过复验的快照写入同一个数据卷。

<details>
<summary>方式 A · 终端扫码</summary>

```bash
docker run --rm -it --init --shm-size=512m \
  --mount type=volume,source=xiaohongshu-mcp-profile,target=/var/lib/xiaohongshu-mcp \
  xiaohongshu-mcp:local node dist/login/index.js --qrcode
```

看到二维码后，用小红书 App 扫码并确认。

</details>

<details>
<summary>方式 B · 复制二维码 PNG</summary>

```bash
docker run --rm --name xiaohongshu-qr-login --init --shm-size=512m \
  --mount type=volume,source=xiaohongshu-mcp-profile,target=/var/lib/xiaohongshu-mcp \
  xiaohongshu-mcp:local node dist/login/index.js --qrcode-image
```

看到 `QR_CODE_PATH` 后，在另一个终端复制 PNG。二维码刷新后可再次复制，扫码后删除宿主机上的副本。

```bash
docker cp "xiaohongshu-qr-login:<QR_CODE_PATH 的值>" ./xiaohongshu-login.png
```

</details>

<details>
<summary>方式 C · 通过 noVNC 登录</summary>

```bash
docker run --rm --init --shm-size=512m \
  -p 127.0.0.1:6080:6080 \
  --mount type=volume,source=xiaohongshu-mcp-profile,target=/var/lib/xiaohongshu-mcp \
  xiaohongshu-mcp:novnc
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
  xiaohongshu-mcp:local
```

从 Docker 宿主机连接 `http://127.0.0.1:3001/mcp`。如需传入宿主机已设置的密钥，可在 `docker run` 中加入 `-e XIAOHONGSHU_API_KEY`。

## 工具列表

| 工具 | 必填参数 | 可选参数 | 返回内容 |
| --- | --- | --- | --- |
| `xiaohongshu_check_login` | 无 | 无 | 账户状态、说明和首页笔记可读性 |
| `xiaohongshu_search_notes` | `keyword` | `offset`、`limit` | 笔记摘要和 `noteId` |
| `xiaohongshu_get_note` | `noteId` | 无 | 正文、来源链接和有序相册索引 |
| `xiaohongshu_view_note_image` | `noteId`、`imageIndex` | 无 | 单张相册图片 |
| `xiaohongshu_list_comments` | `noteId` | `offset`、`limit` | 主评论、`rootCommentId` 和配图索引 |
| `xiaohongshu_list_comment_replies` | `noteId`、`rootCommentId` | `offset`、`limit` | 指定主评论下的回复、`replyId` 和配图索引 |
| `xiaohongshu_view_comment_image` | `noteId`、`rootCommentId`、`imageIndex` | `replyId` | 指定主评论或回复的一张配图 |

**读取笔记。** 先搜索，再用结果中的 `noteId` 调用详情或评论工具。若工具返回 `note_unavailable`，可重新搜索以更新会话内的卡片链接。读取楼中楼时，使用对应笔记下的 `rootCommentId`。查看回复配图时，再带上该楼内的 `replyId`。

**分页。** `offset` 从 0 开始，`limit` 的范围是 1–50。搜索默认 10 条，主评论和回复默认 20 条。结果为 `{ items, page: { hasMore } }`。当 `hasMore` 为 `true` 时，用当前 `offset` 加上返回条数继续读取。为 `false` 时停止，页面已到末尾或本次未能获取更多。确认末尾的列表可在同一登录会话内复用 5 分钟。

**图片。** 相册和评论配图的 `imageIndex` 从 0 开始。文本工具拦截浏览器的图片和媒体请求。图片工具按需取一张，支持 WebP、JPEG、PNG 和 GIF，单图上限 5 MiB，成功时返回一个 MCP `image` 块。

**登录检查。** `status` 表示是否确认账户会话，`homepageNote` 单独表示首页笔记探测结果。`readable` 表示实际读到笔记，`unavailable` 表示遇到明确限制或目标不可用，`skipped` 表示未确认登录，`unknown` 表示观测不足。

## 可选配置

可以在项目根目录创建本地 `config.json`，也可通过 `XIAOHONGSHU_CONFIG` 指定其他 JSON 文件。相对资料目录以配置文件所在目录为基准。优先级为 **环境变量 > JSON 文件 > 内置默认值**。

| 配置文件字段 | 默认值 | 环境变量覆盖 |
| --- | --- | --- |
| `server.transport` | `"http"` | `XIAOHONGSHU_TRANSPORT` |
| `server.host` | `"127.0.0.1"`，容器内为 `"0.0.0.0"` | `XIAOHONGSHU_HTTP_HOST` |
| `server.port` | `3001` | `XIAOHONGSHU_HTTP_PORT` |
| `server.apiKey` | 未设置，启用后 HTTP 需要 Bearer 认证 | `XIAOHONGSHU_API_KEY` |
| `browser.profileDir` | `.xiaohongshu-profile`，容器内为 `/var/lib/xiaohongshu-mcp` | `XIAOHONGSHU_PROFILE` |
| `browser.headed` | `false` | `XIAOHONGSHU_HEADED`，设为 `1` 启用窗口 |
| `login.timeoutMs` | `60000` | `XIAOHONGSHU_LOGIN_TIMEOUT_MS` |
| `pageCache.maxPages` | `6` | `XIAOHONGSHU_MAX_PAGES` |
| `pageCache.idleTtlMs` | `300000` | `XIAOHONGSHU_PAGE_IDLE_TTL_MS` |
| `pageCache.taskTimeoutSeconds` | `45` | `XIAOHONGSHU_BROWSER_TASK_TIMEOUT_SECONDS` |

HTTP 入口拒绝带 `Origin` 的请求。达到浏览器任务时限时，工具返回 `timeout`，超时的工作页在后台关闭。

## 开发与发布

```bash
npm run check
npm test
npm run test:manual
```

`test:manual` 用已有快照打开独立的有头 Chromium，允许图片正常加载。关闭窗口、标签页或按 `Ctrl+C` 可退出。

[CI 工作流](.github/workflows/ci.yml) 在分支提交和 PR 上运行类型检查、测试和两个 Docker 目标的构建配置检查。[发布工作流](.github/workflows/docker.yml) 在推送 `vMAJOR.MINOR.PATCH` 标签时运行。发布标签必须与 `package.json` 和 `package-lock.json` 的版本一致。CI 通过后构建 `mcp`、`novnc` 镜像，发布到 GHCR 并创建 GitHub Release。

登录快照、二维码、`config.json`、`.env*`、本地实验和设计文档，以及依赖与构建产物均保存在本地。
