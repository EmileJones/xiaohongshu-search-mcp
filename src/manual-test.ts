import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runManualTest } from "./app/manual-test.js";

export { openManualBrowser } from "./xiaohongshu/index.js";

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runManualTest();
}
