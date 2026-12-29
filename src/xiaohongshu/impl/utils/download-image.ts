import { XiaohongshuError } from "../../error/index.js";
import type { ImageBlock } from "../../entity/image.js";

const imageHosts = new Set(["sns-webpic-qc.xhscdn.com", "sns-webpic-backup.xhscdn.com"]);
const maxImageBytes = 5 * 1024 * 1024;
const imageTimeoutMs = 10_000;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

export function imageCandidates(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (!value || typeof value !== "object") return [];
  const image = value as Record<string, unknown>;
  const variants = Array.isArray(image.info_list) ? image.info_list.map(item => item?.url) : [];
  const urls = [image.url_default, image.url_pre, image.url, ...variants]
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map(item => item.trim());
  return [...new Set(urls)];
}

function target(value: string, base?: URL): URL | null {
  const source = value.trim();
  if (/^[a-z][a-z\d+.-]*:(?!\/\/)/i.test(source) || /[\\\t\r\n]/.test(source) ||
      /^(?:[a-z][a-z\d+.-]*:)?\/{2,}[^/?#]*@/i.test(source)) return null;
  const url = URL.parse(!base && source.startsWith("//") ? "https:" + source : source, base);
  if (!url || url.username || url.password || url.port || !imageHosts.has(url.hostname)) return null;
  if (url.protocol === "http:" && !base) url.protocol = "https:";
  if (url.protocol !== "https:") return null;
  url.hash = "";
  return url;
}

function hasImageSignature(data: Buffer, mimeType: string): boolean {
  switch (mimeType) {
    case "image/jpeg": return data.subarray(0, 3).toString("hex") === "ffd8ff";
    case "image/png": return data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
    case "image/gif": return ["GIF87a", "GIF89a"].includes(data.subarray(0, 6).toString("latin1"));
    case "image/webp":
      return data.subarray(0, 4).toString("latin1") === "RIFF" &&
        data.subarray(8, 12).toString("latin1") === "WEBP";
    default: return false;
  }
}

function rejectedSource(): XiaohongshuError {
  return new XiaohongshuError("image_source_rejected", "图片来源或跳转目标不在允许范围内。");
}

function tooLarge(): XiaohongshuError {
  return new XiaohongshuError("image_too_large", "图片超过 5 MiB。");
}

function unsupportedImage(): XiaohongshuError {
  return new XiaohongshuError("unsupported_image_type", "图片格式不受支持或响应内容与格式不符。");
}

export async function downloadImage(
  candidates: string[], fetchImage: typeof fetch = fetch, timeoutMs = imageTimeoutMs,
): Promise<ImageBlock> {
  const targets = new Set(candidates.flatMap(candidate => {
    const url = target(candidate);
    return url ? [url.href] : [];
  }));
  if (!targets.size) throw rejectedSource();

  if (timeoutMs <= 0) throw downloadTimeout();
  const signal = AbortSignal.timeout(Math.min(imageTimeoutMs, timeoutMs));
  let firstFailure: unknown;
  for (const href of targets) {
    if (signal.aborted) throw downloadTimeout();
    try {
      return await downloadCandidate(new URL(href), fetchImage, signal);
    } catch (error) {
      if (signal.aborted) throw downloadTimeout();
      if (error instanceof XiaohongshuError && error.code === "rate_limited") throw error;
      firstFailure ??= error;
    }
  }
  throw firstFailure;
}

function downloadTimeout(): XiaohongshuError {
  return new XiaohongshuError("timeout", "图片下载超时。");
}

async function downloadCandidate(url: URL, fetchImage: typeof fetch, signal: AbortSignal): Promise<ImageBlock> {
  let response: Response | undefined;
  try {
    for (let redirects = 0; ; redirects++) {
      response = await fetchImage(url, { redirect: "manual", credentials: "omit", signal });
      if (!redirectStatuses.has(response.status)) break;
      const location = response.headers.get("location");
      const next = location && target(location, url);
      if (!next || redirects === 2) throw rejectedSource();
      void response.body?.cancel().catch(() => undefined);
      response = undefined;
      url = next;
    }

    if (response.status === 429) throw new XiaohongshuError("rate_limited", "图片服务器限制了访问频率。");
    if (!response.ok) throw new XiaohongshuError("image_unavailable", "图片服务器未返回可读取的资源。");
    const mimeType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    if (!mimeType || !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(mimeType) ||
        !response.body) throw unsupportedImage();
    if (Number(response.headers.get("content-length")) > maxImageBytes) throw tooLarge();

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxImageBytes) throw tooLarge();
        if (value.byteLength) chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const data = Buffer.concat(chunks, bytes);
    if (!hasImageSignature(data, mimeType)) throw unsupportedImage();
    return { type: "image", mimeType, data: data.toString("base64") };
  } catch (error) {
    if (error instanceof XiaohongshuError) throw error;
    throw new XiaohongshuError("image_unavailable", "未能读取图片资源。");
  } finally {
    void response?.body?.cancel().catch(() => undefined);
  }
}
