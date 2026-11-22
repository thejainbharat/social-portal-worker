import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeFetch, baseJob, noSleep } from "./helpers.mjs";
import { uploadFacebook } from "../lib/upload/facebook.js";

function fbFake(phases = ["in_progress", "complete"]) {
  let poll = 0;
  return fakeFetch((url, init) => {
    if (url.pathname.startsWith("/drive/")) return { text: "BYTES" };
    if (url.pathname.endsWith("/EXT1/video_reels")) {
      const body = JSON.parse(init.body);
      if (body.upload_phase === "start") return { body: { video_id: "V7", upload_url: "https://rupload.facebook.com/video-upload/v23.0/V7" } };
      if (body.upload_phase === "finish") return { body: { success: true } };
    }
    if (url.hostname === "rupload.facebook.com") return { body: { success: true } };
    if (url.pathname.endsWith("/V7")) {
      return { body: { status: { video_status: "processing", publishing_phase: { status: phases[Math.min(poll++, phases.length - 1)] } } } };
    }
    return { status: 404, body: {} };
  });
}

test("starts, uploads and finishes a Page reel in order", async () => {
  const f = fbFake();
  const res = await uploadFacebook(baseJob({ platform: "facebook" }), { fetch: f, sleep: noSleep });
  assert.equal(res.platformPostId, "V7");
  const steps = f.calls
    .filter((c) => !c.url.pathname.startsWith("/drive/") && !(c.url.hostname === "graph.facebook.com" && c.url.pathname.endsWith("/V7")))
    .map((c) => (c.url.hostname === "rupload.facebook.com" ? "upload" : c.body.upload_phase));
  assert.deepEqual(steps, ["start", "upload", "finish"]);
  const finish = f.calls.find((c) => c.body?.upload_phase === "finish");
  assert.equal(finish.body.video_state, "PUBLISHED");
  assert.equal(finish.body.description, "PRIVATE CAPTION");
  const up = f.calls.find((c) => c.url.hostname === "rupload.facebook.com");
  assert.equal(up.headers.authorization, "OAuth ACCESS-SECRET");
  assert.equal(up.headers.file_size, "3000");
  // Facebook rejects a streamed (chunked) upload unless Content-Length is sent (seen live 22 Nov 2026).
  assert.equal(up.headers["content-length"], "3000");
});

test("shows Facebook's upload error text instead of a bare status", async () => {
  const f = fakeFetch((url) => {
    if (url.pathname.startsWith("/drive/")) return { text: "B" };
    if (url.pathname.endsWith("/video_reels")) return { body: { video_id: "V7", upload_url: "https://rupload.facebook.com/video-upload/v23.0/V7" } };
    if (url.hostname === "rupload.facebook.com") return { status: 400, body: { debug_info: { retriable: false, type: "ParameterValidationError", message: "Invalid Header format" } } };
    return { status: 404, body: {} };
  });
  await assert.rejects(uploadFacebook(baseJob({ platform: "facebook" }), { fetch: f, sleep: noSleep }), /Facebook said: Invalid Header format/);
});

test("stops on a processing error", async () => {
  const f = fakeFetch((url, init) => {
    if (url.pathname.startsWith("/drive/")) return { text: "B" };
    if (url.pathname.endsWith("/video_reels")) return { body: { video_id: "V7", upload_url: "https://rupload.facebook.com/video-upload/v23.0/V7", success: true } };
    if (url.hostname === "rupload.facebook.com") return { body: {} };
    return { body: { status: { video_status: "error" } } };
  });
  await assert.rejects(uploadFacebook(baseJob({ platform: "facebook" }), { fetch: f, sleep: noSleep }), /Facebook could not process/);
});
