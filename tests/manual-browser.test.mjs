import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { launchChromium } from "../dist/xiaohongshu/impl/browser/impl/chromium.js";
import { openManualBrowser } from "../dist/xiaohongshu/index.js";

const origin = "https://www.xiaohongshu.com";

test("manual browser loads the saved snapshot and permits images until the tab closes", { timeout: 15_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "xiaohongshu-manual-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "storage-state.json");
  await assert.rejects(openManualBrowser(path, 5_000, new AbortController().signal,
    () => assert.fail("Chromium must not start without a snapshot")), { code: "login_required" });

  const snapshot = JSON.stringify({ cookies: [], origins: [{
    origin, localStorage: [{ name: "fixture", value: "saved" }],
  }] });
  await writeFile(path, snapshot, { mode: 0o600 });

  const actualBrowser = await launchChromium(false);
  t.after(() => actualBrowser.close());
  const pageReady = Promise.withResolvers();
  const launch = async headed => {
    assert.equal(headed, true);
    const newContext = actualBrowser.newContext.bind(actualBrowser);
    actualBrowser.newContext = async options => {
      const context = await newContext(options);
      context.once("page", page => pageReady.resolve(page));
      await context.route("**/*", route => route.abort());
      await context.route(origin + "/explore", route => route.fulfill({
        contentType: "text/html",
        body: '<img src="/fixture.png">',
      }));
      await context.route(origin + "/fixture.png", route =>
        route.fulfill({ body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/0LgAAAAASUVORK5CYII=", "base64"),
          contentType: "image/png" }));
      return context;
    };
    return actualBrowser;
  };
  const operation = openManualBrowser(path, 5_000, new AbortController().signal, launch);
  const page = await Promise.race([pageReady.promise, operation.then(() => assert.fail("Window closed early"))]);
  await page.waitForFunction(() => document.querySelector("img")?.naturalWidth > 0);
  assert.equal(await page.evaluate(() => localStorage.getItem("fixture")), "saved");
  await page.evaluate(() => localStorage.setItem("fixture", "temporary"));
  await page.close();
  await operation;
  assert.equal(actualBrowser.isConnected(), false);
  assert.equal(await readFile(path, "utf8"), snapshot);
});
