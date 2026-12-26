import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { errors, type Locator } from "playwright";
import { PNG } from "pngjs";
import { toBuffer, toString as renderQrCode } from "qrcode";

const decodeQr: typeof import("jsqr").default = createRequire(import.meta.url)("jsqr");

async function readQrCode(modal: Locator): Promise<Buffer | undefined> {
  for (const image of await modal.locator("img.qrcode-img, canvas").filter({ visible: true }).all()) {
    try {
      const screenshot = await image.screenshot({ timeout: 1_000, animations: "disabled" });
      const { data, width, height } = PNG.sync.read(screenshot);
      const result = decodeQr(new Uint8ClampedArray(data), width, height);
      if (result) return Buffer.from(result.binaryData);
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) throw error;
    }
  }
}

export function watchQrCode(mode: "qrcode" | "qrcode-image", profileDir: string, write: (message: string) => void) {
  let directory: string | undefined;
  let previous: Buffer | undefined;
  return {
    async publish(modal: Locator) {
      const payload = await readQrCode(modal);
      if (!payload || previous?.equals(payload)) return;
      const data = [{ data: payload, mode: "byte" as const }];
      if (mode === "qrcode") {
        const code = await renderQrCode(data, { type: "utf8", margin: 4 });
        write(`请用小红书 App 扫码并在手机上确认。\n\u001b[30;107m${code}\u001b[0m`);
      } else {
        if (!directory) {
          await mkdir(profileDir, { recursive: true, mode: 0o700 });
          directory = await mkdtemp(join(profileDir, ".login-"));
        }
        const path = join(directory, "qrcode.png");
        const temporary = join(directory, "qrcode.tmp");
        const image = await toBuffer(data, { margin: 4, scale: 8 });
        await writeFile(temporary, image, { mode: 0o600, flag: "wx" });
        await rename(temporary, path);
        write(`QR_CODE_PATH=${path}`);
      }
      previous = payload;
    },
    async close() {
      if (directory) await rm(directory, { force: true, recursive: true });
      directory = undefined;
    },
  };
}
