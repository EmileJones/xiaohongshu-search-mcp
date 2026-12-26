import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { XiaohongshuError } from "../dist/xiaohongshu/error/index.js";
import { BrowserTab } from "../dist/xiaohongshu/impl/pages/impl/browser-tab.js";
import { BrowserTabPool } from "../dist/xiaohongshu/impl/tab-pool/impl/browser-tab-pool.js";
import { HomePage } from "../dist/xiaohongshu/impl/pages/impl/home-page.js";
import { readList } from "../dist/xiaohongshu/impl/utils/pagination.js";

const item = id => ({ id });
const deadline = () => Date.now() + 5_000;

test("pagination counts a real extra distinct entry and reuses it on the next call", async () => {
  const list = { entries: new Map(), end: false };
  let rounds = 0;
  const first = await readList(list, { offset: 0, limit: 2 },
    async () => ({ items: [item("a"), item("b")], end: false }),
    async () => { rounds++; return { items: [item("a"), item("c")], end: true }; }, deadline());
  const completed = [item("a"), item("b"), item("c")];
  assert.deepEqual(first, { items: [item("a"), item("b")], page: { hasMore: true }, completed });
  const next = await readList(list, { offset: 2, limit: 2 }, undefined, async () => assert.fail(), deadline());
  assert.deepEqual(next, { items: [item("c")], page: { hasMore: false }, completed });
  assert.equal(rounds, 1);
});

test("pagination returns readable partials on stop and reports a block before any result", async () => {
  const list = { entries: new Map(), end: false };
  const blocked = async () => { throw new XiaohongshuError("access_restricted", "限制"); };
  assert.deepEqual(await readList(list, { offset: 0, limit: 2 },
    async () => ({ items: [item("a")], end: false }), blocked, deadline()),
  { items: [item("a")], page: { hasMore: false } });
  await assert.rejects(readList({ entries: new Map(), end: false }, { offset: 0, limit: 2 }, blocked, blocked, deadline()),
    { code: "access_restricted" });
  let rounds = 0;
  const stalled = await readList(list, { offset: 0, limit: 1 }, undefined,
    async () => { rounds++; return { items: [item("a")], end: false }; }, deadline());
  assert.deepEqual(stalled, { items: [item("a")], page: { hasMore: false } });
  assert.equal(rounds, 2);
});

class FakePage extends EventEmitter {
  closed = false;
  isClosed() { return this.closed; }
  async close() {
    this.closed = true;
    this.emit("close");
  }
}

test("queued stale page operations never receive Playwright and returning creates a new instance", async () => {
  const page = new FakePage();
  const tab = new BrowserTab(page);
  const old = tab.getCurrentPage();
  let finish;
  const flight = new Promise(resolve => { finish = resolve; });
  const changing = tab.transition(old, async raw => {
    assert.equal(raw, page);
    assert.equal(tab.getCurrentPage(), undefined);
    await flight;
  }, () => new HomePage(tab));
  const pending = tab.run(old, async () => assert.fail("stale action ran"));
  finish();
  const next = await changing;
  assert.equal(tab.getCurrentPage(), next);
  assert.notEqual(next, old);
  await assert.rejects(pending, { code: "stale_page" });
  await tab.run(next, async raw => assert.equal(raw, page));
  await tab.close();
});

test("tab pool serializes concurrent use and replaces a tab after failed navigation", async () => {
  const created = [];
  const pool = new BrowserTabPool(async () => {
    const tab = new BrowserTab(new FakePage());
    created.push(tab);
    return tab;
  }, 1, 30_000);
  let finish;
  const wait = new Promise(resolve => { finish = resolve; });
  const failed = pool.usePage("a", deadline(), async tab => {
    await tab.transition(tab.getCurrentPage(), async () => {
      await wait;
      throw new Error("navigation failed");
    }, () => assert.fail("next page was created"));
  });
  const next = pool.usePage("a", deadline(), async tab => {
    assert.equal(created.length, 2);
    assert.notEqual(tab, created[0]);
    assert.equal(created[0].isClosed(), true);
  });
  finish();
  await assert.rejects(failed, /navigation failed/);
  await next;
  await pool.usePage("b", deadline(), async tab => {
    assert.equal(created[1].isClosed(), true);
    assert.equal(tab, created[2]);
  });
  await pool.close();
  assert.equal(created[2].isClosed(), true);
});
