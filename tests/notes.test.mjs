import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { launchChromium } from "../dist/xiaohongshu/impl/browser/impl/chromium.js";
import { BrowserXiaohongshuClient } from "../dist/xiaohongshu/impl/playwright-xiaohongshu-client.js";
import { BrowserTab } from "../dist/xiaohongshu/impl/pages/impl/browser-tab.js";
import { NotePage } from "../dist/xiaohongshu/impl/pages/impl/note-page.js";
import { openNote } from "../dist/xiaohongshu/impl/pages/impl/note-detail.js";
import { downloadImage, imageCandidates } from "../dist/xiaohongshu/impl/utils/download-image.js";

const origin = "https://www.xiaohongshu.com";
const host = "sns-webpic-qc.xhscdn.com";
const id = "a".repeat(24);
const other = "b".repeat(24);
const last = "c".repeat(24);
const photo = "https://" + host + "/fixture";
const image = Buffer.from("RIFF0000WEBP00", "ascii");
const keyword = "样本";
const secondKeyword = "第二个关键词";
const thirdKeyword = "第三个关键词";
const searchPath = "/api/sns/web/v2/search/notes";
const feedPath = "/api/sns/web/v1/feed";
const rootCommentPath = "/api/sns/web/v2/comment/page";

function webp() {
  return new Response(image, { headers: { "Content-Type": "image/webp" } });
}

test("image transport uses allowed candidates and validates HTTPS redirects", async () => {
  const requested = [];
  const result = await downloadImage(
    imageCandidates({ url_default: "https://untrusted.example/a", url: "http://" + host + "/fixture" }),
    async (url, options) => {
      requested.push(url.href);
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "manual");
      assert.equal(options.headers, undefined);
      return requested.length === 1 ? Response.redirect(photo + "-final") : webp();
    },
  );
  assert.deepEqual(requested, [photo, photo + "-final"]);
  assert.deepEqual(result, { type: "image", mimeType: "image/webp", data: image.toString("base64") });
  await downloadImage(["https://sns-webpic-backup.xhscdn.com/fixture"], async url => {
    assert.equal(url.hostname, "sns-webpic-backup.xhscdn.com");
    return webp();
  });

  for (const location of ["https://" + host + "@untrusted.example/a", "http://" + host + "/a", "https://" + host + ":8443/a"]) {
    let calls = 0;
    await assert.rejects(downloadImage([photo], async () => {
      calls++;
      return Response.redirect(location);
    }), { code: "image_source_rejected" });
    assert.equal(calls, 1);
  }

  let redirects = 0;
  await assert.rejects(downloadImage([photo], async () => {
    redirects++;
    return Response.redirect(photo);
  }), { code: "image_source_rejected" });
  assert.equal(redirects, 3);
});

test("image transport tries the next distinct candidate after an interrupted response", async () => {
  const requested = [];
  const signals = [];
  const result = await downloadImage([photo, photo + "#duplicate", photo + "-backup", photo + "-unused"],
    async (url, { signal }) => {
      requested.push(url.href);
      signals.push(signal);
      if (requested.length > 1) return webp();
      const body = new ReadableStream({
        pull(controller) { controller.error(new Error("Connection interrupted")); },
      });
      return new Response(body, { headers: { "content-type": "image/webp" } });
    });
  assert.deepEqual(requested, [photo, photo + "-backup"]);
  assert.equal(signals[0], signals[1]);
  assert.equal(result.data, image.toString("base64"));
});

test("image transport stops trying candidates on rate limits or timeout", async () => {
  const candidates = [photo, photo + "-backup"];
  const requested = [];
  await assert.rejects(downloadImage(candidates, async url => {
    requested.push(url.href);
    return new Response(null, { status: 429 });
  }), { code: "rate_limited" });
  assert.deepEqual(requested, [photo]);

  requested.length = 0;
  await assert.rejects(downloadImage(candidates, async (url, { signal }) => {
    requested.push(url.href);
    await delay(200, undefined, { signal });
    return webp();
  }, 20), { code: "timeout" });
  assert.deepEqual(requested, [photo]);
});

test("image transport checks signature, streaming size and deadline", async () => {
  await assert.rejects(downloadImage([photo], async () => new Response("not image data", {
    headers: { "content-type": "image/png" },
  })), { code: "unsupported_image_type" });

  let canceled = false;
  const large = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(5 * 1024 * 1024));
      controller.enqueue(new Uint8Array(1));
    },
    cancel() { canceled = true; },
  });
  await assert.rejects(downloadImage([photo], async () => new Response(large, {
    headers: { "content-type": "image/webp" },
  })), { code: "image_too_large" });
  assert.equal(canceled, true);

  await assert.rejects(downloadImage([photo], async (_url, options) => {
    await delay(200, undefined, { signal: options.signal });
    return webp();
  }, 20), { code: "timeout" });
});

test("detail merges album addresses in source order and recovers missing albums", async t => {
  const browser = await launchChromium(false);
  t.after(() => browser.close());
  const context = await browser.newContext();
  const href = origin + "/explore/" + id;
  const feedAlbum = [{ url_default: photo + "-feed", url_pre: photo + "-preview" }];
  const pageAlbum = [
    { urlDefault: photo + "-preview", infoList: [{ url: photo + "-initial" }] },
    { urlPre: photo + "-second" },
  ];
  const cases = [
    { feedAlbum, pageAlbum, indices: [1, 0, 0], length: 1, images: [
      [0, [photo + "-feed", photo + "-preview", photo + "-initial", photo + "-slide-0"]],
    ] },
    { feedAlbum: [], pageAlbum, indices: [], length: 2, images: [
      [0, [photo + "-preview", photo + "-initial"]], [1, [photo + "-second"]],
    ] },
    { pageAlbum, indices: [0], length: 2, images: [
      [0, [photo + "-preview", photo + "-initial", photo + "-slide-0"]], [1, [photo + "-second"]],
    ] },
    { feedAlbum: [], pageAlbum, pageNoteId: other, indices: [2, 2], length: null, images: [
      [2, [photo + "-slide-2"]],
    ] },
    { feedAlbum: [], pageAlbum, type: "video", indices: [0], length: 0, images: [] },
    { feedAlbum: [], indices: [], length: 0, images: [] },
  ];
  for (const fixture of cases) {
    const page = await context.newPage();
    const card = { note_id: id, type: fixture.type ?? "normal", image_list: fixture.feedAlbum };
    const state = { note: { noteDetailMap: { [id]: { note: {
      noteId: fixture.pageNoteId ?? id, imageList: fixture.pageAlbum,
    } } } } };
    const slides = fixture.indices.map(index => `<div class="swiper-slide" data-swiper-slide-index="${index}">
      <img src="${photo}-slide-${index}"></div>`).join("");
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.href === href) return route.fulfill({ contentType: "text/html", body: `
        <div id="noteContainer"><h1 id="detail-title">Fixture</h1>${slides}</div>
        <script>
          window.__INITIAL_STATE__ = ${JSON.stringify(state)};
          fetch("${feedPath}", { method: "POST" });
        </script>` });
      if (url.origin === origin && url.pathname === feedPath) {
        return route.fulfill({ json: { code: 0, data: { items: [{ note_card: card }] } } });
      }
      return route.abort();
    });
    const detail = await openNote(page, { id, originalHref: href, keyword: "" }, Date.now() + 10_000);
    assert.equal(detail.albumLength, fixture.length);
    assert.deepEqual([...detail.images], fixture.images);
    await page.close();
  }
});

test("official UI fixture confirms ordered search cards, captured-link restore, and zero-based album", async t => {
  const browser = await launchChromium(false);
  t.after(() => browser.close());
  const context = await browser.newContext();
  const opened = [];
  let searchRequests = 0;
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/explore") return route.fulfill({ contentType: "text/html", body: homeFixture() });
    if (url.pathname === rootCommentPath) {
      return route.fulfill({ json: { code: 0, data: { comments: [], has_more: false } } });
    }
    if (url.pathname === searchPath) {
      const { keyword: query, page } = route.request().postDataJSON();
      if (![keyword, secondKeyword, thirdKeyword].includes(query))
        return route.fulfill({ json: { code: 0, data: { items: [], has_more: false } } });
      searchRequests++;
      const ids = page === 1 ? [id, id, other] : [other, last];
      const items = ids.map(id => ({ id, note_card: { type: "normal", display_title: "响应标题" } }));
      return route.fulfill({ json: { code: 0, data: { has_more: page === 1, items } } });
    }
    if (url.pathname === feedPath) {
      const { source_note_id: noteId, direct } = route.request().postDataJSON();
      opened.push({ noteId, direct });
      return route.fulfill({ json: { code: 0, data: { items: [{
        note_card: {
          note_id: noteId, type: "normal", title: "详情标题",
          ...(direct ? {} : { desc: "" }),
          image_list: [{ url_default: photo + "-0" }, { url_default: photo + "-1" }],
        },
      }] } } });
    }
    if (url.pathname === "/search_result/" + id && url.searchParams.get("xsec_token") === "fixture")
      return route.fulfill({ contentType: "text/html", body: directFixture() });
    return route.abort();
  });

  const page = await context.newPage();
  const tab = new BrowserTab(page);
  const home = tab.getCurrentPage();
  const deadline = () => Date.now() + 10_000;
  const search = await home.search(keyword, deadline());
  const first = await search.listNotes({ offset: 0, limit: 1 }, deadline());
  assert.deepEqual(first.items.map(item => item.id), [id]);
  assert.equal(first.items[0].title, "网页标题");
  assert.equal(first.items[0].noteType, "image");
  assert.equal(first.items[0].sourceLink, origin + "/search_result/" + id);
  assert.equal(first.page.hasMore, true);

  const note = await search.openNote(id, deadline());
  assert.equal(tab.getCurrentPage(), note);
  await assert.rejects(search.listNotes({ offset: 0, limit: 1 }, deadline()), { code: "stale_page" });
  const detail = await note.readDetail(deadline());
  assert.equal(detail.title, "详情标题");
  assert.equal(detail.text, "");
  assert.deepEqual([...detail.images.keys()], [0, 1]);
  assert.equal(detail.images.get(1)[0], photo + "-1");
  assert.equal(new URL(page.url()).pathname, "/explore/" + id);

  const resumedSearch = await note.backToSearch(deadline());
  assert.notEqual(resumedSearch, search);
  assert.equal(tab.getCurrentPage(), resumedSearch);
  assert.equal(new URL(page.url()).pathname, "/search_result");
  assert.equal(page.listenerCount("response"), 0);
  await assert.rejects(note.readDetail(deadline()), { code: "stale_page" });
  const next = await resumedSearch.listNotes({ offset: 1, limit: 2 }, deadline());
  assert.deepEqual(next.items.map(item => item.id), [other, last]);
  assert.equal(next.page.hasMore, false);
  assert.equal(searchRequests, 2);

  const otherTab = new BrowserTab(await context.newPage());
  const resumed = await NotePage.openFrom(otherTab, otherTab.getCurrentPage(),
    { ...first.items[0], keyword }, deadline());
  const direct = await resumed.readDetail(deadline());
  assert.equal(direct.text, null);
  assert.deepEqual([...direct.images.keys()], [0, 1]);
  assert.deepEqual(opened, [{ noteId: id, direct: false }, { noteId: id, direct: true }]);

  await tab.close();
  const afterEviction = new BrowserTab(await context.newPage());
  const rebuiltSearch = await afterEviction.getCurrentPage().search(keyword, deadline());
  const recoveredNote = await rebuiltSearch.openNote(last, deadline());
  assert.equal(recoveredNote.noteId, last);
  assert.equal(searchRequests, 4);
  assert.deepEqual(opened.at(-1), { noteId: last, direct: false });

  let version = 1;
  let created = 0;
  const client = new BrowserXiaohongshuClient({
    refresh: async () => version,
    createTab: async () => { created++; return new BrowserTab(await context.newPage()); },
  }, { maxPages: 3, idleTtlMs: 300_000, taskTimeoutSeconds: 10 }, { commentLimit: 5 });
  try {
    const query = { keyword, offset: 0, limit: 1 };
    const hit = (await client.searchNotes(query)).items[0];
    assert.equal(hit.noteId, id);
    assert.equal(new URL(hit.sourceLink).search, "");
    const location = { noteId: hit.noteId };
    const detail = await client.getNote(location);
    assert.deepEqual(detail.images, [{ imageIndex: 0 }, { imageIndex: 1 }]);
    assert.deepEqual(detail.comments, []);
    assert.equal(detail.hasMoreComments, false);
    assert.equal(opened.length, 4);
    await client.searchNotes({ ...query, keyword: secondKeyword });
    assert.deepEqual(await client.getNote(location), detail);
    assert.equal(opened.length, 4);

    const continued = await client.searchNotes({ ...query, offset: 1, limit: 2 });
    assert.deepEqual(continued.items.map(item => item.noteId), [other, last]);
    assert.equal(searchRequests, 7);
    await client.searchNotes({ ...query, keyword: secondKeyword });
    await client.searchNotes({ ...query, keyword: thirdKeyword });
    assert.deepEqual(await client.getNote(location), detail);
    assert.equal(searchRequests, 8);
    assert.deepEqual(opened.slice(-2), [{ noteId: id, direct: true }, { noteId: id, direct: true }]);

    const beforeCache = created;
    assert.deepEqual(await client.searchNotes({ ...query, offset: 1 }), {
      items: [continued.items[0]], page: { hasMore: true },
    });
    assert.equal(created, beforeCache);

    version++;
    await assert.rejects(client.getNote(location), { code: "note_unavailable" });
    assert.equal(searchRequests, 8);
  } finally {
    await client.close();
  }
});

test("a hidden search box can load the public results page and confirm an empty result", async t => {
  const browser = await launchChromium(false);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route(origin + "/**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/explore") {
      return route.fulfill({ contentType: "text/html", body: '<input id="search-input" hidden>' });
    }
    if (url.pathname === "/search_result/" && url.searchParams.get("keyword") === keyword) {
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<script>
        fetch(${JSON.stringify(searchPath)}, {
          method: "POST", body: JSON.stringify({ keyword: ${JSON.stringify(keyword)}, page: 1 })
        });
      </script>` });
    }
    if (url.pathname === searchPath) {
      return route.fulfill({ json: { code: 0, data: { items: [], has_more: false } } });
    }
    return route.abort();
  });
  const tab = new BrowserTab(page);
  const search = await tab.getCurrentPage().search(keyword, Date.now() + 10_000);
  assert.deepEqual(await search.listNotes({ offset: 0, limit: 10 }, Date.now() + 10_000),
    { items: [], page: { hasMore: false }, completed: [] });
});

test("search uses the official image filter and counts only confirmed images in its fallback", async t => {
  const browser = await launchChromium(false);
  t.after(() => browser.close());
  const video = "d".repeat(24);
  const unknown = "e".repeat(24);
  for (const official of [true, false]) {
    const page = await browser.newPage();
    const requests = [];
    await page.route(origin + "/**", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/explore") return route.fulfill({ contentType: "text/html", body: homeFixture(official) });
      if (url.pathname !== searchPath) return route.abort();
      const { keyword: query, page: number, note_type: type } = route.request().postDataJSON();
      if (query !== keyword) return route.fulfill({ json: { code: 0, data: { items: [] } } });
      requests.push([type, number]);
      const rows = type === 2 ? [[last, "normal"]] : number === 1 ? [[video, "video"], [unknown, "new-type"], [id, "normal"]]
        : [[last, "normal"]];
      const items = rows.map(([id, type]) => ({ id, note_card: { type } }));
      return route.fulfill({ json: { code: 0, data: { items, has_more: type !== 2 && number === 1 } } });
    });

    try {
      const tab = new BrowserTab(page);
      const deadline = () => Date.now() + 12_000;
      const search = await tab.getCurrentPage().search(keyword, deadline());
      const first = await search.listNotes({ offset: 0, limit: 1 }, deadline());
      assert.deepEqual(first.items.map(item => item.id), official ? [last] : [id]);
      assert.equal(first.page.hasMore, !official);
      const next = await search.listNotes({ offset: 1, limit: 1 }, deadline());
      assert.deepEqual(next.items.map(item => item.id), official ? [] : [last]);
      assert.equal(next.page.hasMore, false);
      assert.deepEqual(requests, official ? [[0, 1], [2, 1]] : [[0, 1], [0, 2]]);
    } finally {
      await page.close();
    }
  }
});

function noteFixture() {
  return `async function note(id, direct) {
    if (!direct) history.pushState({}, "", "/explore/" + id);
    await fetch(${JSON.stringify(feedPath)}, { method: "POST", body: JSON.stringify({ source_note_id: id, direct }) });
    const article = document.createElement("section");
    article.id = "noteContainer";
    article.innerHTML = '<h1 id="detail-title">详情标题</h1><div class="note-content"></div>' +
      [1, 0, 1, 0].map(index => '<div class="swiper-slide" data-swiper-slide-index="' + index +
        '"><img src="${photo}-' + index + '"></div>').join('');
    document.body.append(article);
    await fetch(${JSON.stringify(rootCommentPath)} + "?note_id=" + id);
  }`;
}

function homeFixture(official = false) {
  return `<!doctype html><meta charset="utf-8"><input id="search-input">
  ${official ? '<button id="filter" hidden>筛选</button><button id="image" hidden>图文</button>' : ''}
  <main class="feeds-container" style="min-height:1800px"></main>
  <script>
  ${noteFixture()}
  const input = document.querySelector("#search-input");
  const result = document.querySelector("main");
  window.addEventListener("popstate", () => document.querySelector("#noteContainer")?.remove());
  async function batch(keyword, page, note_type = 0) {
    const response = await fetch(${JSON.stringify(searchPath)}, {
      method: "POST", body: JSON.stringify({ keyword, page, note_type }),
    });
    const { data } = await response.json();
    for (const item of data.items) {
      const card = document.createElement("section");
      card.className = "note-item";
      card.style.minHeight = "100px";
      card.innerHTML = '<a href="/search_result/' + item.id + '?xsec_token=fixture">笔记</a><div class="title">网页标题</div>';
      card.querySelector("a").onclick = event => { event.preventDefault(); void note(item.id, false); };
      result.append(card);
    }
  }
  const filter = document.querySelector("#filter");
  const image = document.querySelector("#image");
  filter?.addEventListener("mouseenter", () => { image.hidden = false; });
  image?.addEventListener("click", async () => {
    result.replaceChildren();
    await batch(input.value, 1, 2);
  });
  input.addEventListener("keydown", async event => {
    if (event.key !== "Enter") return;
    const search = new URL("/search_result", location.origin);
    search.searchParams.set("keyword", input.value);
    history.pushState({}, "", search);
    await batch(input.value, 1);
    if (filter) filter.hidden = false;
    window.addEventListener("scroll", async () => {
      await batch("unrelated", 2);
      await batch(input.value, 2);
    }, { once: true });
  });
  </script>`;
}

function directFixture() {
  return `<!doctype html><meta charset="utf-8"><script>
    ${noteFixture()}
    void note(${JSON.stringify(id)}, true);
  </script>`;
}
