import { deepEqual, equal } from "node:assert/strict";
import { test } from "node:test";
import { contextOptions, launchChromium } from "../dist/xiaohongshu/impl/browser/impl/chromium.js";

test("a launched browser hides automation and matches the context locale", { timeout: 15_000 }, async t => {
  const browser = await launchChromium(false);
  t.after(() => browser.close());
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  const fingerprint = await page.evaluate(() => ({
    webdriver: navigator.webdriver,
    languages: navigator.languages,
    userAgent: navigator.userAgent,
  }));
  equal(fingerprint.webdriver, false);
  deepEqual(fingerprint.languages, ["zh-CN", "zh"]);
  equal(fingerprint.userAgent.includes("Headless"), false);
});
