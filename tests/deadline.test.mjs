import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeDeadline } from "../dist/xiaohongshu/impl/browser/impl/deadline.js";
import { createMcpServer } from "../dist/mcp/impl/server.js";
import { BrowserXiaohongshuClient } from "../dist/xiaohongshu/impl/playwright-xiaohongshu-client.js";
import { BrowserTabPool } from "../dist/xiaohongshu/impl/tab-pool/impl/browser-tab-pool.js";
import { BrowserTab } from "../dist/xiaohongshu/impl/pages/impl/browser-tab.js";
import { XiaohongshuMcpClient } from "../dist/mcp/impl/xiaohongshu-tools.js";

const limit = 200;
const timeout = { code: "timeout" };
const options = { timeout: 5_000 };

class FakePage extends EventEmitter {
  closed = false;
  closeCount = 0;
  closeGate;

  isClosed() { return this.closed; }

  async close() {
    this.closeCount++;
    await this.closeGate;
    this.closed = true;
    this.emit("close");
  }
}

test("an operation completing after its cutoff still times out before the timer runs", async t => {
  const deadline = Date.now() + 1_000;
  let invalidations = 0;
  await assert.rejects(beforeDeadline(deadline, async () => {
    t.mock.method(Date, "now", () => deadline);
    return "late result";
  }, () => { invalidations++; }), timeout);
  assert.equal(invalidations, 1);
});

test("tab work times out before physical close, invalidates its page and retains capacity while closing", options, async () => {
  const activity = Promise.withResolvers();
  const finishClose = Promise.withResolvers();
  const started = Promise.withResolvers();
  const pages = [];
  const pool = new BrowserTabPool(async () => {
    const page = new FakePage();
    if (pages.length === 0) page.closeGate = finishClose.promise;
    pages.push(page);
    return new BrowserTab(page);
  }, 1, 30_000);
  try {
    const work = pool.usePage("same", Date.now() + limit, tab => {
      const page = tab.getCurrentPage();
      const result = tab.run(page, async () => {
        started.resolve({ tab, page });
        return activity.promise;
      });
      return result;
    });
    const expired = assert.rejects(work, timeout);
    const { tab, page } = await started.promise;
    await expired;
    assert.equal(tab.getCurrentPage(), undefined);
    assert.equal(pages[0].isClosed(), false);
    assert.equal(pages[0].closeCount, 1);
    const queuedPageWork = assert.rejects(tab.run(page, async () => assert.fail("stale action ran")), { code: "stale_page" });

    for (const key of ["same", "different"]) {
      await assert.rejects(pool.usePage(key, Date.now() + limit, async () => assert.fail("retiring slot was reused")), timeout);
      assert.equal(pages.length, 1);
    }
    activity.resolve("late result");
    await queuedPageWork;
    finishClose.resolve();
    const next = await pool.usePage("same", Date.now() + 2_000, async tab => tab);
    assert.notEqual(next, tab);
    assert.equal(pages[0].isClosed(), true);
    assert.equal(pages.length, 2);
  } finally {
    activity.resolve();
    finishClose.resolve();
    await pool.close();
  }
});

test("a tab created after its caller timed out is closed without running the old action", options, async () => {
  const finishCreation = Promise.withResolvers();
  const created = new FakePage();
  let attempts = 0;
  const pool = new BrowserTabPool(async () => {
    if (++attempts === 1) {
      await finishCreation.promise;
      return new BrowserTab(created);
    }
    return new BrowserTab(new FakePage());
  }, 1, 30_000);
  try {
    const use = (key, work) => pool.usePage(key, Date.now() + limit, work);
    await assert.rejects(use("first", async () => assert.fail("late-created page executed old work")), timeout);
    await assert.rejects(use("second", async () => assert.fail("creation lost capacity tracking")), timeout);
    assert.equal(attempts, 1);
    finishCreation.resolve();
    await pool.usePage("first", Date.now() + 2_000, async () => assert.equal(created.isClosed(), true));
    assert.equal(attempts, 2);
    assert.equal(created.closeCount, 1);
  } finally {
    finishCreation.resolve();
    await pool.close();
  }
});

async function mcpClient(t, browser) {
  const operations = new BrowserXiaohongshuClient(browser, {
    maxPages: 2, idleTtlMs: 30_000, taskTimeoutSeconds: limit / 1_000,
  }, { commentLimit: 5 });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer([new XiaohongshuMcpClient(operations)]);
  const client = new Client({ name: "deadline-test", version: "1.0.0" });
  t.after(async () => {
    await Promise.all([client.close(), server.close(), operations.close()]);
  });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

function assertTimeoutResult(result) {
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent, undefined);
  assert.equal(JSON.parse(result.content[0].text).code, "timeout");
}

test("an MCP call returns timeout while snapshot refresh is still unresolved", options, async t => {
  const refresh = Promise.withResolvers();
  const client = await mcpClient(t, {
    refresh: () => refresh.promise,
    createTab: async () => assert.fail("late refresh started browser work"),
  });
  assertTimeoutResult(await client.callTool({ name: "xiaohongshu_check_login", arguments: {} }));
  refresh.resolve(1);
});

test("an MCP call returns timeout while the browser action and its physical close are still unresolved", options, async t => {
  const navigation = Promise.withResolvers();
  const finishClose = Promise.withResolvers();
  t.after(() => {
    navigation.resolve();
    finishClose.resolve();
  });
  const page = new FakePage();
  page.closeGate = finishClose.promise;
  page.goto = () => navigation.promise;
  page.url = () => "about:blank";
  const tab = new BrowserTab(page);
  const client = await mcpClient(t, {
    refresh: async () => 1,
    createTab: async () => tab,
  });
  assertTimeoutResult(await client.callTool({ name: "xiaohongshu_check_login", arguments: {} }));
  assert.equal(tab.getCurrentPage(), undefined);
  assert.equal(page.isClosed(), false);
  assert.equal(page.closeCount, 1);
});
