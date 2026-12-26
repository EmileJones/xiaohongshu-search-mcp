import { equal, rejects } from "node:assert/strict";
import { test } from "node:test";
import { launchChromium } from "../dist/xiaohongshu/impl/browser/impl/chromium.js";
import { xiaohongshuOrigin } from "../dist/xiaohongshu/impl/constant/site.js";
import { BrowserTab } from "../dist/xiaohongshu/impl/pages/impl/browser-tab.js";
import { HomePage } from "../dist/xiaohongshu/impl/pages/impl/home-page.js";
import { NotePage } from "../dist/xiaohongshu/impl/pages/impl/note-page.js";

const noteId = "a".repeat(24);
const target = `/explore/${noteId}?xsec_token=fixture`;

for (const mode of ["readable", "unavailable", "unknown"]) {
  test(`an authenticated homepage keeps its account status when the note probe is ${mode}`, async t => {
    const browser = await launchChromium(false);
    t.after(() => browser.close());
    const page = await browser.newPage();
    const tab = new BrowserTab(page);
    let visited = 0;
    await page.route(`${xiaohongshuOrigin}/**`, async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/explore") {
        return route.fulfill({
          contentType: "text/html",
          body: `
            <section class="note-item">
              <a hidden href="/explore/${"b".repeat(24)}">Hidden</a>
              ${mode === "unknown" ? "" : `<a href="${target}">Recommended note</a>`}
            </section>
            <script>fetch("/api/sns/web/v2/user/me")</script>
          `,
        });
      }

      if (url.pathname === "/api/sns/web/v2/user/me") {
        return route.fulfill({ json: { code: 0, data: { guest: false, user_id: "fixture-user" } } });
      }

      if (url.pathname + url.search === target) {
        visited++;
        if (mode === "unavailable") {
          return route.fulfill({ status: 403, contentType: "text/html; charset=utf-8", body: "<h1>访问受限</h1>" });
        }
        return route.fulfill({
          contentType: "text/html",
          body: '<div class="note-container"><h1 id="detail-title">Fixture title</h1></div>',
        });
      }

      return route.abort();
    });

    const home = tab.getCurrentPage();
    equal(home instanceof HomePage, true);
    equal((await home.checkAccount(Date.now() + 8_000)).status, "authenticated");
    const result = await home.probeHomepageNote(Date.now() + (mode === "unknown" ? 350 : 8_000));
    equal(result, mode);
    equal(visited, mode === "unknown" ? 0 : 1);

    if (mode === "readable") {
      equal(tab.getCurrentPage() instanceof NotePage, true);
      await rejects(home.probeHomepageNote(Date.now() + 1_000), { code: "stale_page" });
    }
  });
}
