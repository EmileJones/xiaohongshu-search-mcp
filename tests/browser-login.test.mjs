import { deepEqual, equal, match, rejects } from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { toBuffer } from "qrcode";
import { classifyAccess } from "../dist/xiaohongshu/impl/utils/browser-page.js";
import { xiaohongshuOrigin } from "../dist/xiaohongshu/impl/constant/site.js";
import { BrowserSession } from "../dist/xiaohongshu/impl/browser/impl/session.js";
import { saveVerifiedState } from "../dist/xiaohongshu/impl/browser/impl/storage-state.js";
import { checkLogin } from "../dist/xiaohongshu/impl/login/login-status.js";
import { watchQrCode } from "../dist/xiaohongshu/impl/login/qrcode.js";

const emptyState = { cookies: [], origins: [] };
const newState = {
  cookies: [],
  origins: [{ origin: xiaohongshuOrigin, localStorage: [{ name: "state-fixture", value: "new" }] }],
};
const explore = xiaohongshuOrigin + "/explore";
const accountApi = "https://edith.xiaohongshu.com/api/sns/web/v2/user/me";

async function profile(t) {
  const directory = await mkdtemp(join(tmpdir(), "xiaohongshu-browser-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, path: join(directory, "storage-state.json") };
}

async function writeSnapshot(path, state, verify = async () => {}, signal = new AbortController().signal) {
  return saveVerifiedState(path, state, verify, signal);
}

test("snapshot verification and cancellation preserve the previous private state", async t => {
  const { directory, path } = await profile(t);
  await writeSnapshot(path, emptyState);
  await rejects(writeSnapshot(path, newState, async candidate => {
    equal((await stat(candidate)).mode & 0o777, 0o600);
    deepEqual(JSON.parse(await readFile(candidate, "utf8")), newState);
    deepEqual(JSON.parse(await readFile(path, "utf8")), emptyState);
    throw new Error("failed verification");
  }), /failed verification/);

  const controller = new AbortController();
  await rejects(writeSnapshot(path, newState, async () => {
    controller.abort(new Error("cancelled before replacement"));
  }, controller.signal), /cancelled before replacement/);
  deepEqual(JSON.parse(await readFile(path, "utf8")), emptyState);
  deepEqual(await readdir(directory), ["storage-state.json"]);
});

test("snapshot rotation closes old pages and new work pages block image requests", async t => {
  const { path } = await profile(t);
  const session = await BrowserSession.launch(path, false);
  t.after(() => session.close());
  const version = await session.refresh();
  const oldPage = await session.createPage(version);

  await writeSnapshot(path, newState);
  const [nextVersion, sameVersion] = await Promise.all([session.refresh(), session.refresh()]);
  equal(nextVersion, version + 1);
  equal(sameVersion, nextVersion);
  equal(oldPage.isClosed(), true);
  await rejects(session.createPage(version), { code: "unknown_access_state" });

  const page = await session.createPage(nextVersion);
  await page.route(explore, route => route.fulfill({
    contentType: "text/html", body: '<img src="/cover.png">',
  }));
  const failedImage = page.waitForEvent("requestfailed", {
    predicate: request => request.url() === xiaohongshuOrigin + "/cover.png",
    timeout: 3_000,
  });
  await page.goto(explore);
  match((await failedImage).failure().errorText, /BLOCKED_BY_CLIENT/);
  equal(await page.evaluate(() => localStorage.getItem("state-fixture")), "new");
});

test("login check requires the same-page account proof and distinguishes explicit block signals", async t => {
  const { path } = await profile(t);
  const session = await BrowserSession.launch(path, false);
  t.after(() => session.close());
  const page = await session.createPage(await session.refresh());
  let markup = '<span title="我">我</span>';
  let body = { code: 0, data: { guest: false, user_id: "fixture-user", nickname: "fixture-name" } };
  await page.route(explore, route => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: markup + `<script>fetch(${JSON.stringify(accountApi)})</script>`,
  }));
  await page.route(accountApi, route => route.fulfill({
    headers: { "access-control-allow-origin": xiaohongshuOrigin },
    json: body,
  }));
  const check = () => checkLogin(page, Date.now() + 1_000);

  const authenticated = await check();
  equal(authenticated.status, "authenticated");
  deepEqual(Object.keys(authenticated).sort(), ["message", "status"]);
  body = { code: 0, data: { guest: false, user_id: "" } };
  equal((await check()).status, "unknown");
  body = { code: -101 };
  equal((await check()).status, "guest");

  markup = "<p>请完成安全验证</p>";
  equal((await check()).status, "verification_required");
  markup = "<p>当前网络存在风险</p>";
  equal((await check()).status, "access_restricted");
  markup = '<div class="parent-comment"><p>访问频繁</p></div><div class="note-content"><p>当前网络存在风险</p></div>';
  await page.goto(explore);
  await classifyAccess(page);
});

test("QR publisher updates a private PNG and removes temporary files", async t => {
  const { directory, path } = await profile(t);
  const session = await BrowserSession.launch(path, false);
  t.after(() => session.close());
  const browser = await session.createPage(await session.refresh());
  const output = [];
  const publisher = watchQrCode("qrcode-image", directory, line => output.push(line));
  t.after(() => publisher.close());
  async function display(payload) {
    const png = await toBuffer(payload);
    await browser.setContent(`<div class="login-container"><img class="qrcode-img" src="data:image/png;base64,${png.toString("base64")}"></div>`);
    await publisher.publish(browser.locator(".login-container"));
  }
  await display("fixture-qr-one");
  equal(output.length, 1);
  const image = output[0].slice("QR_CODE_PATH=".length);
  equal((await stat(image)).mode & 0o777, 0o600);
  const previous = await readFile(image);
  await display("fixture-qr-one");
  equal(output.length, 1);
  await display("fixture-qr-two");
  equal(output.length, 2);
  equal(output[1], output[0]);
  equal((await readFile(image)).equals(previous), false);
  await publisher.close();
  deepEqual(await readdir(directory), []);
});
