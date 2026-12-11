import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeFetch, baseJob, noSleep } from "./helpers.mjs";
import { uploadInstagram } from "../lib/upload/instagram.js";

// Instagram Login accounts only accept a link to the video, so the robot shares the Drive file by link
// for a few minutes, gives Instagram the direct download link, and removes the sharing afterwards.
function igFake(statuses, { failPublish = false } = {}) {
  let poll = 0;
  return fakeFetch((url, init) => {
    const method = init.method || "GET";
    if (url.hostname === "www.googleapis.com" && url.pathname.endsWith("/permissions") && method === "POST") return { body: { id: "PERM1" } };
    if (url.hostname === "www.googleapis.com" && url.pathname.endsWith("/permissions/PERM1") && method === "DELETE") return { status: 204 };
    if (url.hostname === "graph.instagram.com" && url.pathname.endsWith("/EXT1/media") && method === "POST") return { body: { id: "C1" } };
    if (url.hostname === "graph.instagram.com" && url.pathname.endsWith("/C1")) return { body: { status_code: statuses[Math.min(poll++, statuses.length - 1)] } };
    if (url.pathname.endsWith("/EXT1/media_publish")) return failPublish ? { status: 400, body: { error: { message: "nope" } } } : { body: { id: "MEDIA9" } };
    return { status: 404, body: { error: { message: "unhandled" } } };
  });
}

test("shares the video by link, gives Instagram the link, waits, publishes and unshares", async () => {
  const f = igFake(["IN_PROGRESS", "FINISHED"]);
  const res = await uploadInstagram(baseJob({ platform: "instagram" }), { fetch: f, sleep: noSleep });
  assert.equal(res.platformPostId, "MEDIA9");
  const share = f.calls.find((c) => c.url.pathname.endsWith("/permissions") && c.method === "POST");
  assert.equal(share.url.pathname, "/drive/v3/files/file1/permissions");
  assert.deepEqual(share.body, { type: "anyone", role: "reader" });
  assert.equal(share.headers.authorization, "Bearer DRIVE-SECRET");
  const create = f.calls.find((c) => c.url.pathname.endsWith("/EXT1/media"));
  assert.equal(create.body.media_type, "REELS");
  assert.equal(create.body.video_url, "https://drive.usercontent.google.com/download?id=file1&export=download&confirm=t");
  assert.equal(create.body.caption, "PRIVATE CAPTION");
  assert.equal(create.headers.authorization, "Bearer ACCESS-SECRET");
  const pub = f.calls.find((c) => c.url.pathname.endsWith("/media_publish"));
  assert.equal(pub.body.creation_id, "C1");
  const order = f.calls.map((c) => (c.method === "DELETE" ? "unshare" : c.url.pathname.endsWith("/media_publish") ? "publish" : null)).filter(Boolean);
  assert.deepEqual(order, ["unshare", "publish"]);
});

test("removes the link sharing even when Instagram fails", async () => {
  const f = igFake(["ERROR"]);
  await assert.rejects(uploadInstagram(baseJob({ platform: "instagram" }), { fetch: f, sleep: noSleep }), /Instagram could not process the video/);
  assert.ok(f.calls.some((c) => c.method === "DELETE" && c.url.pathname.endsWith("/permissions/PERM1")));
});

test("gives up after 10 minutes of waiting, and unshares", async () => {
  const f = igFake(["IN_PROGRESS"]);
  await assert.rejects(uploadInstagram(baseJob({ platform: "instagram" }), { fetch: f, sleep: noSleep }), /Instagram took too long/);
  assert.ok(f.calls.some((c) => c.method === "DELETE"));
});

test("can stop before publishing, for the free check", async () => {
  const f = igFake(["FINISHED"]);
  const res = await uploadInstagram(baseJob({ platform: "instagram" }), { fetch: f, sleep: noSleep, skipPublish: true });
  assert.equal(res.platformPostId, null);
  assert.equal(res.containerId, "C1");
  assert.equal(f.calls.some((c) => c.url.pathname.endsWith("/media_publish")), false);
  assert.ok(f.calls.some((c) => c.method === "DELETE"));
});

// 9 to 11 Dec 2026: media_publish answered "Application request limit reached" but the post went live; retries
// posted the same carousel 5 to 7 times.
function publishErrorFake(afterStatus, { mediaList = true } = {}) {
  let published = false;
  return fakeFetch((url, init) => {
    const method = init.method || "GET";
    if (url.hostname === "www.googleapis.com" && url.pathname.endsWith("/permissions") && method === "POST") return { body: { id: "PERM1" } };
    if (url.hostname === "www.googleapis.com" && method === "DELETE") return { status: 204 };
    if (url.pathname.endsWith("/EXT1/media") && method === "POST") return { body: { id: "C1" } };
    if (url.pathname.endsWith("/EXT1/media") && method === "GET") return mediaList ? { body: { data: [{ id: "LIVE7" }] } } : { status: 400, body: { error: { message: "Application request limit reached" } } };
    if (url.pathname.endsWith("/C1")) {
      if (!published) return { body: { status_code: "FINISHED" } };
      return afterStatus === "LIMIT" ? { status: 400, body: { error: { code: 4, message: "Application request limit reached" } } } : { body: { status_code: afterStatus } };
    }
    if (url.pathname.endsWith("/EXT1/media_publish")) { published = true; return { status: 400, body: { error: { code: 4, message: "Application request limit reached" } } }; }
    return { status: 404, body: {} };
  });
}

test("a publish error on a post that went live counts as posted", async () => {
  const res = await uploadInstagram(baseJob({ platform: "instagram" }), { fetch: publishErrorFake("PUBLISHED"), sleep: noSleep });
  assert.equal(res.platformPostId, "LIVE7");
});

test("a publish error on a post that went live is still posted when the id lookup fails", async () => {
  const res = await uploadInstagram(baseJob({ platform: "instagram" }), { fetch: publishErrorFake("PUBLISHED", { mediaList: false }), sleep: noSleep });
  assert.equal(res.platformPostId, null);
});

test("a publish error on a container that did not publish is a normal error (safe to retry)", async () => {
  await assert.rejects(
    uploadInstagram(baseJob({ platform: "instagram" }), { fetch: publishErrorFake("FINISHED"), sleep: noSleep }),
    (err) => /request limit/.test(err.message) && !err.committed
  );
});

test("a publish error that cannot be checked is committed (never retried by the portal)", async () => {
  await assert.rejects(
    uploadInstagram(baseJob({ platform: "instagram" }), { fetch: publishErrorFake("LIMIT"), sleep: noSleep }),
    (err) => /request limit/.test(err.message) && err.committed === true
  );
});
