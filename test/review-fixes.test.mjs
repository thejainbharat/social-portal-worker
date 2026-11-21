import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeFetch, baseJob, noSleep } from "./helpers.mjs";
import { runJob } from "../post.mjs";
import { check } from "../lib/common.js";
import { uploadFacebook } from "../lib/upload/facebook.js";
import { uploadTikTok } from "../lib/upload/tiktok.js";
import { uploadInstagram } from "../lib/upload/instagram.js";
import { uploadYouTube } from "../lib/upload/youtube.js";
import { driveStream } from "../lib/drive.js";

const env = { PORTAL_URL: "https://portal.test", WORKER_SECRET: "WS" };

test("retries the result report before giving up", async () => {
  let posts = 0;
  const f = fakeFetch((url, init) => {
    if ((init.method || "GET") === "GET") return { body: baseJob() };
    posts++;
    return posts < 3 ? { status: 503, body: {} } : { body: { ok: true } };
  });
  const code = await runJob("42", { fetch: f, env, log: () => {}, sleep: noSleep, uploaders: { youtube: async () => ({ platformPostId: "y" }) } });
  assert.equal(code, 0);
  assert.equal(posts, 3);
});

test("Meta's expired token answer (400, code 190) asks for reconnecting", async () => {
  const res = new Response(JSON.stringify({ error: { message: "Error validating access token", type: "OAuthException", code: 190 } }), { status: 400 });
  await assert.rejects(check("Instagram", res), (e) => e.reconnect === true);
});

test("a Google Drive error never flags the platform account", async () => {
  const f = fakeFetch(() => ({ status: 401, body: { error: { message: "Invalid Credentials" } } }));
  await assert.rejects(driveStream(baseJob(), "file1", { fetch: f }), (e) => e.reconnect === false);
});

test("a Facebook timeout after publishing is marked as possibly posted", async () => {
  const f = fakeFetch((url, init) => {
    if (url.pathname.startsWith("/drive/")) return { text: "B" };
    if (url.pathname.endsWith("/video_reels")) return { body: { video_id: "V7", upload_url: "https://rupload.facebook.com/video-upload/v23.0/V7", success: true } };
    if (url.hostname === "rupload.facebook.com") return { body: {} };
    return { body: { status: { video_status: "processing", publishing_phase: { status: "in_progress" } } } };
  });
  await assert.rejects(uploadFacebook(baseJob({ platform: "facebook" }), { fetch: f, sleep: noSleep }), (e) => e.committed === true);
});

test("a TikTok status timeout after the upload is marked as possibly posted", async () => {
  const f = fakeFetch((url, init) => {
    if (url.pathname.startsWith("/drive/")) return { text: "x".repeat(3000) };
    if (url.pathname === "/v2/post/publish/creator_info/query/") return { body: { data: { privacy_level_options: ["SELF_ONLY"] }, error: { code: "ok" } } };
    if (url.pathname === "/v2/post/publish/video/init/") return { body: { data: { publish_id: "P1", upload_url: "https://open-upload.tiktokapis.com/u" }, error: { code: "ok" } } };
    if (url.hostname === "open-upload.tiktokapis.com") return { status: 201, body: {} };
    return { body: { data: { status: "PROCESSING_UPLOAD" }, error: { code: "ok" } } };
  });
  await assert.rejects(uploadTikTok(baseJob({ platform: "tiktok" }), { fetch: f, sleep: noSleep }), (e) => e.committed === true);
});

test("a network error while Instagram publishes is marked as possibly posted", async () => {
  const f = fakeFetch((url, init) => {
    if (url.pathname.startsWith("/drive/")) return { text: "B" };
    if (url.pathname.endsWith("/EXT1/media")) return { body: { id: "C1", uri: "https://rupload.facebook.com/ig-api-upload/v23.0/C1" } };
    if (url.hostname === "rupload.facebook.com") return { body: {} };
    if (url.pathname.endsWith("/C1")) return { body: { status_code: "FINISHED" } };
    if (url.pathname.endsWith("/media_publish")) throw new TypeError("fetch failed");
    return { status: 404, body: {} };
  });
  await assert.rejects(uploadInstagram(baseJob({ platform: "instagram" }), { fetch: f, sleep: noSleep }), (e) => e.committed === true);
});

test("an Instagram publish refused with an error answer is a normal failure", async () => {
  const f = fakeFetch((url) => {
    if (url.pathname.startsWith("/drive/")) return { text: "B" };
    if (url.pathname.endsWith("/EXT1/media")) return { body: { id: "C1", uri: "https://rupload.facebook.com/ig-api-upload/v23.0/C1" } };
    if (url.hostname === "rupload.facebook.com") return { body: {} };
    if (url.pathname.endsWith("/C1")) return { body: { status_code: "FINISHED" } };
    return { status: 400, body: { error: { message: "media not ready", code: 9007 } } };
  });
  await assert.rejects(uploadInstagram(baseJob({ platform: "instagram" }), { fetch: f, sleep: noSleep }), (e) => !e.committed);
});

test("the worker passes 'possibly posted' to the portal", async () => {
  const f = fakeFetch((url, init) => ((init.method || "GET") === "GET" ? { body: baseJob() } : { body: { ok: true } }));
  const err = Object.assign(new Error("Facebook took too long."), { name: "UploadError", committed: true });
  await runJob("42", { fetch: f, env, log: () => {}, sleep: noSleep, uploaders: { youtube: async () => { throw err; } } });
  assert.equal(f.calls[1].body.committed, true);
});

test("the YouTube upload sends the access token with the file", async () => {
  const f = fakeFetch((url, init) => {
    if (url.pathname.startsWith("/drive/")) return { text: "X" };
    if (init.method === "POST") return { body: {}, headers: { location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=U1" } };
    return { body: { id: "y1" } };
  });
  await uploadYouTube(baseJob(), { fetch: f });
  assert.equal(f.calls.find((c) => c.method === "PUT").headers.authorization, "Bearer ACCESS-SECRET");
});
