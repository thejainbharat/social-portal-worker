import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeFetch, baseJob, noSleep } from "./helpers.mjs";
import { uploadInstagram } from "../lib/upload/instagram.js";

function igFake(statuses) {
  let poll = 0;
  return fakeFetch((url, init) => {
    if (url.pathname.startsWith("/drive/")) return { text: "VIDEOBYTES" };
    if (url.hostname === "graph.instagram.com" && url.pathname.endsWith("/EXT1/media") && init.method === "POST") {
      return { body: { id: "C1", uri: "https://rupload.facebook.com/ig-api-upload/v23.0/C1" } };
    }
    if (url.hostname === "rupload.facebook.com") return { body: { success: true } };
    if (url.pathname.endsWith("/C1") && (init.method || "GET") === "GET") return { body: { status_code: statuses[Math.min(poll++, statuses.length - 1)] } };
    if (url.pathname.endsWith("/EXT1/media_publish")) return { body: { id: "MEDIA9" } };
    return { status: 404, body: { error: { message: "unhandled" } } };
  });
}

test("creates a resumable reel container, uploads, waits and publishes", async () => {
  const f = igFake(["IN_PROGRESS", "FINISHED"]);
  const res = await uploadInstagram(baseJob({ platform: "instagram" }), { fetch: f, sleep: noSleep });
  assert.equal(res.platformPostId, "MEDIA9");
  const create = f.calls.find((c) => c.url.pathname.endsWith("/EXT1/media"));
  assert.equal(create.body.media_type, "REELS");
  assert.equal(create.body.upload_type, "resumable");
  assert.equal(create.body.caption, "PRIVATE CAPTION");
  const up = f.calls.find((c) => c.url.hostname === "rupload.facebook.com");
  assert.equal(up.headers.authorization, "OAuth ACCESS-SECRET");
  assert.equal(up.headers.offset, "0");
  assert.equal(up.headers.file_size, "3000");
  assert.equal(f.calls.filter((c) => c.url.hostname === "graph.instagram.com" && c.url.pathname.endsWith("/C1")).length, 2);
  const pub = f.calls.find((c) => c.url.pathname.endsWith("/media_publish"));
  assert.equal(pub.body.creation_id, "C1");
});

test("stops when Instagram reports an error status", async () => {
  const f = igFake(["ERROR"]);
  await assert.rejects(uploadInstagram(baseJob({ platform: "instagram" }), { fetch: f, sleep: noSleep }), /Instagram could not process the video/);
});

test("gives up after 10 minutes of waiting", async () => {
  const f = igFake(["IN_PROGRESS"]);
  await assert.rejects(uploadInstagram(baseJob({ platform: "instagram" }), { fetch: f, sleep: noSleep }), /Instagram took too long/);
});

test("can stop before publishing, for the free live check", async () => {
  const f = igFake(["FINISHED"]);
  const res = await uploadInstagram(baseJob({ platform: "instagram" }), { fetch: f, sleep: noSleep, skipPublish: true });
  assert.equal(res.platformPostId, null);
  assert.equal(res.containerId, "C1");
  assert.equal(f.calls.some((c) => c.url.pathname.endsWith("/media_publish")), false);
});
