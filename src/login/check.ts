import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runLoginCheck } from "../app/login-check.js";

export { checkLogin, loginCheckFailure } from "../xiaohongshu/impl/login/login-status.js";

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runLoginCheck();
}
