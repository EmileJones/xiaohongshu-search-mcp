import { getConfig } from "../config.js";
import { mapError, runLogin } from "../xiaohongshu/index.js";

async function login(args: string[]): Promise<void> {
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

export async function runLoginCommand(args: string[]): Promise<void> {
  await login(args).catch(error => {
    console.error(JSON.stringify(mapError(error)));
    process.exitCode = 1;
  });
}
