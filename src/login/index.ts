import { getConfig } from "../config/index.js";
import { mapError } from "../xiaohongshu/error.js";
import { runLogin } from "./session.js";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length > 1) throw new Error("Unexpected arguments");
  switch (args[0]) {
    case "--ui": return runLogin("ui", getConfig());
    case "--qrcode": return runLogin("qrcode", getConfig());
    case "--qrcode-image":
    case undefined: return runLogin("qrcode-image", getConfig());
    default:
      console.error("用法：node dist/login/index.js [--ui | --qrcode | --qrcode-image]");
      process.exitCode = 1;
  }
}

await main().catch(error => {
  console.error(JSON.stringify(mapError(error)));
  process.exitCode = 1;
});
