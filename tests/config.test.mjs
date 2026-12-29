import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadConfig } from "../dist/config.js";

test("note comment limit uses the environment, config file, then the built-in default", async t => {
  const directory = await mkdtemp(join(tmpdir(), "xhs-config-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.json");
  const env = { XIAOHONGSHU_CONFIG: path };
  const writeLimit = commentLimit => writeFile(path, JSON.stringify({ note: { commentLimit } }));

  await writeLimit(undefined);
  assert.equal(loadConfig(env).note.commentLimit, 5);
  await writeLimit(10);
  assert.equal(loadConfig(env).note.commentLimit, 10);
  assert.equal(loadConfig({ ...env, XIAOHONGSHU_NOTE_COMMENT_LIMIT: "50" }).note.commentLimit, 50);
  for (const invalid of ["", "0", "51", "2.5"]) {
    assert.throws(() => loadConfig({ ...env, XIAOHONGSHU_NOTE_COMMENT_LIMIT: invalid }),
      /XIAOHONGSHU_NOTE_COMMENT_LIMIT/);
  }
  for (const invalid of [0, 51, 2.5, "10"]) {
    await writeLimit(invalid);
    assert.throws(() => loadConfig(env), /note\.commentLimit/);
  }
});
