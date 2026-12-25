import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once, on } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import manifest from "../package.json" with { type: "json" };

const serverIdentity = { name: "xiaohongshu-search", title: "小红书 MCP", version: manifest.version };

async function freePort() {
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  return port;
}

async function environment(t) {
  const path = await mkdtemp(join(tmpdir(), "xhs-mcp-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return { ...process.env, XIAOHONGSHU_PROFILE: path, XIAOHONGSHU_HEADED: "0" };
}

test("stdio connects to the actual server and lists its tools", { timeout: 20_000 }, async t => {
  const env = await environment(t);
  const transport = new StdioClientTransport({
    command: process.execPath, args: ["dist/index.js"], env: { ...env, XIAOHONGSHU_TRANSPORT: "stdio" }, stderr: "pipe",
  });
  const client = new Client({ name: "stdio-test", version: "1.0.0" });
  t.after(() => client.close());
  await client.connect(transport);
  assert.deepEqual(client.getServerVersion(), serverIdentity);
  assert.equal((await client.listTools()).tools.length, 7);
  const result = await client.callTool({ name: "xiaohongshu_get_note", arguments: { noteRef: "invalid" } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /validation/i);
});

test("Streamable HTTP checks route, method, Origin, Bearer and serves MCP", { timeout: 20_000 }, async t => {
  const env = await environment(t);
  const port = await freePort();
  const secret = "transport-test";
  const proc = spawn(process.execPath, ["dist/index.js"], {
    env: {
      ...env, XIAOHONGSHU_TRANSPORT: "http", XIAOHONGSHU_HTTP_HOST: "127.0.0.1",
      XIAOHONGSHU_HTTP_PORT: String(port), XIAOHONGSHU_API_KEY: secret,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const exited = once(proc, "exit");
  t.after(async () => { proc.kill("SIGTERM"); await exited; });
  const controller = new AbortController();
  try {
    await Promise.race([
      (async () => {
        let line = "";
        for await (const [chunk] of on(proc.stderr, "data", { signal: controller.signal })) {
          line = (line + chunk).slice(-1024);
          if (line.includes("HTTP listening")) return;
        }
      })(),
      exited.then(([code]) => { throw new Error(`HTTP server exited during startup (${code})`); }),
    ]);
  } finally {
    controller.abort();
    proc.stderr.resume();
  }
  const url = new URL(`http://127.0.0.1:${port}/mcp`);
  assert.equal((await fetch(new URL("/missing", url))).status, 404);
  assert.equal((await fetch(url)).status, 405);
  assert.equal((await fetch(url, { method: "POST", headers: { Origin: "https://example.com" } })).status, 403);
  assert.equal((await fetch(url, { method: "POST" })).status, 401);
  const client = new Client({ name: "http-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Authorization: `Bearer ${secret}` } },
  });
  t.after(() => client.close());
  await client.connect(transport);
  assert.deepEqual(client.getServerVersion(), serverIdentity);
  assert.equal((await client.listTools()).tools.length, 7);
  const result = await client.callTool({ name: "xiaohongshu_list_comments", arguments: { noteRef: "invalid" } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /validation/i);
});
