import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../dist/config.js";
import { launchChromium } from "../dist/xiaohongshu/impl/browser/impl/chromium.js";
import { BrowserXiaohongshuClient } from "../dist/xiaohongshu/impl/playwright-xiaohongshu-client.js";
import { BrowserTab } from "../dist/xiaohongshu/impl/pages/impl/browser-tab.js";
import { NotePage } from "../dist/xiaohongshu/impl/pages/impl/note-page.js";

const origin = "https://www.xiaohongshu.com";
const noteId = "aaaaaaaaaaaaaaaaaaaaaaaa";
const note = { id: noteId, originalHref: origin + "/explore/" + noteId, keyword: "fixture" };
const rootPath = "/api/sns/web/v2/comment/page";
const replyPath = "/api/sns/web/v2/comment/sub/page";
const rootPicture = "https://sns-webpic-qc.xhscdn.com/fixture-root.webp";
const replyPicture = "https://sns-webpic-qc.xhscdn.com/fixture-reply.webp";
const deadline = () => Date.now() + 12_000;
const pageCache = { maxPages: 1, idleTtlMs: 300_000, taskTimeoutSeconds: 10 };

function row(id, fields = {}) {
  return {
    id, note_id: noteId, user_info: { nickname: fields.name ?? id },
    content: fields.content ?? "response text",
    create_time: 1_750_000_000_000, like_count: "4",
    ...fields,
  };
}

function payload(comments, has_more) {
  return { code: 0, data: { comments, has_more } };
}

async function fixture(t, html, respond) {
  const browser = await launchChromium(false);
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  const tab = new BrowserTab(page);
  const requests = [];
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/explore/" + noteId) {
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
    }
    requests.push(url);
    const result = respond(url);
    return result ? route.fulfill(result) : route.abort();
  });
  const notePage = await NotePage.openFrom(tab, tab.getCurrentPage(), note, deadline());
  return { page, tab, notePage, requests };
}

test("note page keeps DOM order, scopes replies, and reads only response attachments", async t => {
  const html = `<!doctype html><style>
    .comments-container { width: 360px; height: 120px; overflow-y: auto; }
    .parent-comment { min-height: 130px; }
  </style>
  <div class="note-detail-mask"><div class="note-content">正文</div><div id="comments" class="comments-container"></div></div>
  <script>
    const note = "${noteId}";
    const comments = document.querySelector("#comments");
    const first = \`<div class="parent-comment">
      <div class="comment-item" id="comment-root-a"><div class="author"><span class="name">可见作者</span></div>
        <div class="note-text">可见正文<img src="/inline-emoji" alt="表情"></div>
        <div class="comment-picture"><img src="/picture-in-dom"></div>
      </div>
      <div class="reply-container"><div class="comment-item" id="comment-inline"><div class="note-text">已有回复</div></div>
        <button class="show-more" onclick="expand(this)">展开</button>
      </div>
    </div>\`;
    const second = \`<div class="parent-comment">
      <div class="comment-item" id="comment-root-b"><div class="note-text">第二条</div></div>
      <div class="reply-container"><button class="show-more" onclick="window.__wrongClick = true">展开</button></div>
    </div>\`;
    fetch("${rootPath}?note_id=" + note).then(r => r.json()).then(() => {
      setTimeout(() => { comments.innerHTML = first + second; }, 200);
    });
    function expand(button) {
      fetch("${replyPath}?note_id=" + note + "&root_comment_id=root-b").then(r => r.json());
      fetch("${replyPath}?note_id=" + note + "&root_comment_id=root-a").then(r => r.json()).then(() => {
        button.insertAdjacentHTML("beforebegin", '<div class="comment-item" id="comment-reply"><div class="note-text">展开回复</div></div>');
        button.remove();
      });
    }
    comments.addEventListener("scroll", () => {
      if (comments.dataset.advanced) return;
      comments.dataset.advanced = "1";
      fetch("${rootPath}?note_id=" + note + "&cursor=next").then(r => r.json()).then(() => {
        comments.insertAdjacentHTML("beforeend", '<div class="parent-comment"><div class="comment-item" id="comment-root-c"><div class="note-text"></div></div></div><div class="end-container">- THE END -</div>');
      });
    });
  </script>`;
  const { page, tab, notePage, requests } = await fixture(t, html, url => {
    if (url.pathname === rootPath) {
      return { json: url.searchParams.has("cursor") ? payload([row("root-c", { content: "" })], false) :
        payload([
          row("root-b", { sub_comment_has_more: true }),
          row("root-a", {
            sub_comment_count: 2, sub_comment_has_more: true,
            sub_comments: [row("inline", { pictures: [] })],
            pictures: [null, { url_default: rootPicture }],
          }),
        ], true) };
    }
    if (url.pathname === replyPath) {
      return { json: url.searchParams.get("root_comment_id") === "root-a"
        ? payload([
          row("inline"),
          row("reply", {
            pictures: [{ url_default: replyPicture }],
            target_comment: { user_info: { nickname: "被回复的人" } },
          }),
        ], false)
        : payload([row("reply", { pictures: [{ url_default: rootPicture }] })], false) };
    }
  });

  const roots = await notePage.listComments({ offset: 0, limit: 1 }, deadline());
  assert.deepEqual(roots.items.map(item => item.id), ["root-a"]);
  assert.deepEqual(roots.items[0], {
    id: "root-a", authorName: "可见作者", text: "可见正文",
    postedAt: "2025-06-15T15:06:40.000Z", likeCount: 4, replyCount: 2,
    pictures: new Map([[1, [rootPicture]]]),
  });
  assert.equal(roots.page.hasMore, true);

  const inline = await notePage.listReplies("root-a", { offset: 0, limit: 1 }, deadline());
  assert.deepEqual(inline.items.map(item => item.id), ["inline"]);
  assert.equal(inline.page.hasMore, true);
  const expanded = await notePage.listReplies("root-a", { offset: 0, limit: 2 }, deadline());
  assert.deepEqual(expanded.items.map(item => item.id), ["inline", "reply"]);
  assert.equal(expanded.items[1].text, "展开回复");
  assert.equal(expanded.items[1].replyToAuthorName, "被回复的人");
  assert.deepEqual(expanded.items[1].pictures, new Map([[0, [replyPicture]]]));
  assert.equal(expanded.page.hasMore, false);
  assert.deepEqual((await notePage.findComment("root-a", "reply", deadline())).pictures,
    new Map([[0, [replyPicture]]]));
  await assert.rejects(notePage.findComment("root-a", "root-b", deadline()), { code: "comment_unavailable" });
  assert.equal(await page.evaluate(() => window.__wrongClick), undefined);

  const final = await notePage.listComments({ offset: 0, limit: 3 }, deadline());
  assert.deepEqual(final.items.map(item => item.id), ["root-a", "root-b", "root-c"]);
  assert.equal(final.items[2].text, "");
  assert.equal(final.page.hasMore, false);
  const last = await notePage.listComments({ offset: 2, limit: 1 }, deadline());
  assert.deepEqual(last.items.map(item => item.id), ["root-c"]);
  assert.equal(last.page.hasMore, false);
  assert.equal(requests.filter(url => url.pathname === rootPath).length, 2);
  assert.equal(page.listenerCount("response"), 1);
  let borrows = 0;
  const client = new BrowserXiaohongshuClient({
    refresh: async () => 1,
    createTab: async () => { assert.equal(++borrows, 1); return tab; },
  }, pageCache, { commentLimit: 5 });
  try {
    const query = { noteId, offset: 0, limit: 1 };
    const rootQuery = { ...query, rootCommentId: "root-a" };
    await client.listComments(query);
    await client.listCommentReplies(rootQuery);
    await page.close();
    assert.equal(page.listenerCount("response"), 0);
    const cachedRoots = await client.listComments({ ...query, offset: 1 });
    assert.deepEqual(cachedRoots.items.map(item => item.rootCommentId), ["root-b"]);
    assert.deepEqual(cachedRoots.page, { hasMore: true });
    const cachedReplies = await client.listCommentReplies({ ...rootQuery, offset: 1 });
    assert.deepEqual(cachedReplies.items.map(item => [item.replyId, item.pictures]),
      [["reply", [{ imageIndex: 0 }]]]);
    assert.deepEqual(cachedReplies.page, { hasMore: false });
    assert.equal(borrows, 1);
  } finally {
    await client.close();
  }
});

test("note page recognizes a scoped empty list without a rendered container", async t => {
  const html = `<!doctype html><div class="note-container"><div class="note-content">正文</div></div>
    <script>fetch("${rootPath}?note_id=other");fetch("${rootPath}?note_id=${noteId}");</script>`;
  const { notePage } = await fixture(t, html, url => ({
    json: url.searchParams.get("note_id") === noteId ? payload([], false) : payload([row("wrong")], true),
  }));
  assert.deepEqual(await notePage.listComments({ offset: 0, limit: 20 }, deadline()),
    { items: [], page: { hasMore: false }, completed: [] });
});

for (const [count, commentLimit] of [[3, 5], [5, 5], [6, 5], [8, 7]]) {
  test(`note detail returns up to ${commentLimit} of ${count} visible root comments`, async t => {
    const directory = await mkdtemp(join(tmpdir(), "xhs-comment-config-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const path = join(directory, "config.json");
    await writeFile(path, JSON.stringify(commentLimit === 5 ? {} : { note: { commentLimit } }));
    const config = loadConfig({ XIAOHONGSHU_CONFIG: path });
    const ids = Array.from({ length: count }, (_, index) => `root-${index + 1}`);
    const cards = ids.map(id => `<div class="parent-comment">
      <div class="comment-item" id="comment-${id}"><div class="note-text">${id}</div></div>
    </div>`);
    const html = `<!doctype html>
      <div class="note-container">
        <div class="note-content"><div class="desc">正文</div></div>
        <div class="comments-container" style="height: 36px; overflow-y: auto">${cards.slice(0, 5).join("")}</div>
      </div>
      <script>
        const commentsUrl = "${rootPath}?note_id=${noteId}";
        fetch(commentsUrl);
        if (${count} > 5) {
          const container = document.querySelector(".comments-container");
          container.addEventListener("scroll", async () => {
            await fetch(commentsUrl + "&cursor=next");
            container.insertAdjacentHTML("beforeend", ${JSON.stringify(cards.slice(5).join(""))});
          }, { once: true });
        }
      </script>`;
    const { tab } = await fixture(t, html, url => {
      const next = url.searchParams.has("cursor");
      return { json: payload((next ? ids.slice(5) : ids.slice(0, 5)).map(id => row(id)), !next && count > 5) };
    });
    const client = new BrowserXiaohongshuClient({
      refresh: async () => 1, createTab: async () => tab,
    }, pageCache, config.note);
    try {
      const detail = await client.getNote({ noteId });
      assert.equal(detail.text, "正文");
      assert.equal("noteType" in detail, false);
      assert.deepEqual(detail.comments.map(comment => comment.rootCommentId), ids.slice(0, commentLimit));
      assert.equal(detail.hasMoreComments, count > commentLimit);
      if (detail.hasMoreComments) {
        const next = await client.listComments({ noteId, offset: detail.comments.length, limit: 20 });
        assert.deepEqual(next.items.map(comment => comment.rootCommentId), ids.slice(commentLimit));
        assert.equal(next.page.hasMore, false);
      }
    } finally {
      await client.close();
    }
  });
}

test("note page maps an explicit matched response block before returning any results", async t => {
  const html = `<!doctype html><div class="note-container"><div class="note-content">正文</div></div>
    <script>fetch("${rootPath}?note_id=${noteId}");</script>`;
  const { tab, notePage } = await fixture(t, html, () => ({ status: 429, json: {} }));
  await assert.rejects(notePage.listComments({ offset: 0, limit: 20 }, deadline()), { code: "rate_limited" });
  const client = new BrowserXiaohongshuClient({
    refresh: async () => 1, createTab: async () => tab,
  }, pageCache, { commentLimit: 5 });
  try {
    await assert.rejects(client.getNote({ noteId }), { code: "rate_limited" });
  } finally {
    await client.close();
  }
});
