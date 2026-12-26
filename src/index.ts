import { serve } from "./app/index.js";

serve().catch((error: unknown) => {
  process.stderr.write(`xiaohongshu-search startup: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
