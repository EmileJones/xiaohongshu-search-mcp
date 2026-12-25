import { mkdir, mkdtemp, open, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BrowserContext } from "playwright";
import { XiaohongshuError } from "../xiaohongshu/error.js";

export type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;
type SnapshotRead = { revision: string | null; state?: StorageState };

export async function loadStorageState(path: string, revision?: string | null): Promise<SnapshotRead | undefined> {
  try {
    const file = await open(path, "r");
    try {
      // Use the identity of the open descriptor, so a concurrent rename cannot
      // attach the replacement's revision to the previous file's contents.
      const info = await file.stat({ bigint: true });
      const current = `${info.dev}:${info.ino}:${info.mtimeNs}:${info.ctimeNs}:${info.size}`;
      if (current === revision) return undefined;
      const state: StorageState = JSON.parse(await file.readFile("utf8"));
      if (!Array.isArray(state?.cookies) || !Array.isArray(state?.origins)) {
        throw new Error("Invalid storage state");
      }
      return { revision: current, state };
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return revision === null ? undefined : { revision: null };
    }
    throw new XiaohongshuError("internal_error", "无法读取保存的浏览器会话。请运行 npm run login 重新登录。");
  }
}

export async function saveVerifiedState(
  path: string, state: StorageState, verify: (candidate: string) => Promise<void>, signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(join(directory, ".candidate-"));
  const candidate = join(temporary, "storage-state.json");
  try {
    await writeFile(candidate, JSON.stringify(state), { mode: 0o600, flag: "wx" });
    signal.throwIfAborted();
    await verify(candidate);
    signal.throwIfAborted();
    // The verified candidate is on the same filesystem, so readers see an
    // entire old or new snapshot even when a service is actively reading it.
    await rename(candidate, path);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
