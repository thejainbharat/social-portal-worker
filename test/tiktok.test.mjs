import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeFetch, baseJob, noSleep } from "./helpers.mjs";
import { uploadTikTok } from "../lib/upload/tiktok.js";

const MB = 1024 * 1024;

function tiktokFake({ options = ["PUBLIC_TO_EVERYONE", "SELF_ONLY"], statuses = ["PROCESSING_UPLOAD", "PUBLISH_COMPLETE"] } = {}) {
  let poll = 0;
  return fakeFetch((url, init) => {
    if (url.pathname.startsWith("/drive/")) {
      const [a, b] = init.headers.range.replace("bytes=", "").split("-").map(Number);
      return { text: "x".repeat(b - a + 1) };
    }
    if (url.pathname === "/v2/post/publish/creator_info/query/") return { body: { data: { privacy_level_options: options }, error: { code: "ok" } } };
    if (url.pathname === "/v2/post/publish/video/init/") return { body: { data: { publish_id: "P1", upload_url: "https://open-upload.tiktokapis.com/upload/?id=U" }, error: { code: "ok" } } };
    if (url.hostname === "open-upload.tiktokapis.com") return { status: 201, body: {} };
    if (url.pathname === "/v2/post/publish/status/fetch/") return { body: { data: { status: statuses[Math.min(poll++, statuses.length - 1)] }, error: { code: "ok" } } };
    return { status: 404, body: {} };
  });
}

test("a 25 MB video goes up in 2 chunks with the right ranges", async () => {
  const f = tiktokFake();
  const size = 25 * MB;
  const res = await uploadTikTok(baseJob({ platform: "tiktok", sizeBytes: size, tiktokPublic: true }), { fetch: f, sleep: noSleep });
  assert.equal(res.platformPostId, "P1");
  assert.equal(res.needsYou, false);
  const init = f.calls.find((c) => c.url.pathname === "/v2/post/publish/video/init/");
  assert.deepEqual(init.body.source_info, { source: "FILE_UPLOAD", video_size: size, chunk_size: 10 * MB, total_chunk_count: 2 });
  assert.equal(init.body.post_info.privacy_level, "PUBLIC_TO_EVERYONE");
  assert.equal(init.body.post_info.title, "PRIVATE CAPTION");
  const puts = f.calls.filter((c) => c.url.hostname === "open-upload.tiktokapis.com");
  assert.deepEqual(puts.map((p) => p.headers["content-range"]), ["bytes 0-10485759/26214400", "bytes 10485760-26214399/26214400"]);
});

test("a small video goes up as one chunk", async () => {
  const f = tiktokFake();
  await uploadTikTok(baseJob({ platform: "tiktok", sizeBytes: 3 * MB }), { fetch: f, sleep: noSleep });
  const init = f.calls.find((c) => c.url.pathname === "/v2/post/publish/video/init/");
  assert.equal(init.body.source_info.total_chunk_count, 1);
  assert.equal(init.body.source_info.chunk_size, 3 * MB);
});

test("posts privately until TikTok approves the app, and says Bharat must finish it", async () => {
  const f = tiktokFake();
  const res = await uploadTikTok(baseJob({ platform: "tiktok", tiktokPublic: false }), { fetch: f, sleep: noSleep });
  const init = f.calls.find((c) => c.url.pathname === "/v2/post/publish/video/init/");
  assert.equal(init.body.post_info.privacy_level, "SELF_ONLY");
  assert.equal(res.needsYou, true);
});

test("falls back to private when public is not offered", async () => {
  const f = tiktokFake({ options: ["SELF_ONLY"] });
  const res = await uploadTikTok(baseJob({ platform: "tiktok", tiktokPublic: true }), { fetch: f, sleep: noSleep });
  const init = f.calls.find((c) => c.url.pathname === "/v2/post/publish/video/init/");
  assert.equal(init.body.post_info.privacy_level, "SELF_ONLY");
  assert.equal(res.needsYou, true);
});

test("a failed publish throws", async () => {
  const f = tiktokFake({ statuses: ["FAILED"] });
  await assert.rejects(uploadTikTok(baseJob({ platform: "tiktok" }), { fetch: f, sleep: noSleep }), /TikTok could not publish/);
});

test("an invalid token asks for reconnecting", async () => {
  const f = fakeFetch(() => ({ status: 401, body: { error: { code: "access_token_invalid", message: "expired" } } }));
  await assert.rejects(uploadTikTok(baseJob({ platform: "tiktok" }), { fetch: f, sleep: noSleep }), (e) => e.reconnect === true);
});
