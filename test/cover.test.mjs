// Covers (the job's thumbDriveFileId) on short videos: YouTube Shorts, Instagram Reels and Facebook Page reels.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeFetch, baseJob, noSleep } from "./helpers.mjs";
import { uploadYouTube } from "../lib/upload/youtube.js";
import { uploadInstagram } from "../lib/upload/instagram.js";
import { uploadFacebook } from "../lib/upload/facebook.js";
import { runJob } from "../post.mjs";

const YT_LOCATION = { location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=U1" };

function youtubeFake({ thumbnail = { body: {} }, coverRead = null } = {}) {
  return fakeFetch((url, init) => {
    if (coverRead && url.pathname === "/drive/v3/files/cover1") return coverRead;
    if (url.pathname.startsWith("/drive/")) return { text: "BYTES" };
    if (url.pathname === "/upload/youtube/v3/videos" && init.method === "POST") return { body: {}, headers: YT_LOCATION };
    if (init.method === "PUT") return { body: { id: "yt123" } };
    if (url.pathname === "/upload/youtube/v3/thumbnails/set") return thumbnail;
    return { status: 404, body: { error: { message: "unhandled" } } };
  });
}

const collect = () => {
  const lines = [];
  return { lines, log: (l) => lines.push(l) };
};

// YouTube

test("YouTube sets the cover as the thumbnail of a Short", async () => {
  const f = youtubeFake();
  const out = collect();
  const res = await uploadYouTube(baseJob({ shape: "short", thumbDriveFileId: "cover1" }), { fetch: f, log: out.log });
  assert.equal(res.platformPostId, "yt123");
  const thumb = f.calls.find((c) => c.url.pathname === "/upload/youtube/v3/thumbnails/set");
  assert.equal(thumb.url.searchParams.get("videoId"), "yt123");
  assert.equal(thumb.headers["content-type"], "image/jpeg");
  assert.equal(thumb.headers.authorization, "Bearer ACCESS-SECRET");
  const read = f.calls.find((c) => c.url.pathname === "/drive/v3/files/cover1");
  assert.equal(read.headers.authorization, "Bearer DRIVE-SECRET");
  assert.deepEqual(out.lines, []);
});

test("YouTube makes no thumbnail call for a Short without a cover", async () => {
  const f = youtubeFake();
  await uploadYouTube(baseJob({ shape: "short" }), { fetch: f });
  assert.equal(f.calls.some((c) => c.url.pathname === "/upload/youtube/v3/thumbnails/set"), false);
});

test("a refused Short thumbnail is one short log note, never a token or message, and the post succeeds", async () => {
  const f = youtubeFake({ thumbnail: { status: 403, body: { error: { message: "The user cannot set custom thumbnails." } } } });
  const out = collect();
  const res = await uploadYouTube(baseJob({ shape: "short", thumbDriveFileId: "cover1" }), { fetch: f, log: out.log });
  assert.equal(res.platformPostId, "yt123");
  assert.deepEqual(out.lines, ["job 42 thumbnail not set (YouTube 403)"]);
});

test("a cover Drive cannot read is noted as a Drive problem and the post succeeds", async () => {
  const f = youtubeFake({ coverRead: { status: 404, body: { error: { message: "File not found" } } } });
  const out = collect();
  const res = await uploadYouTube(baseJob({ shape: "short", thumbDriveFileId: "cover1" }), { fetch: f, log: out.log });
  assert.equal(res.platformPostId, "yt123");
  assert.deepEqual(out.lines, ["job 42 thumbnail not set (Drive 404)"]);
  assert.equal(f.calls.some((c) => c.url.pathname === "/upload/youtube/v3/thumbnails/set"), false);
});

test("a network error on the thumbnail call is noted and the post succeeds", async () => {
  const inner = youtubeFake();
  const f = async (input, init) => {
    if (String(input).includes("/thumbnails/set")) throw new TypeError("fetch failed");
    return inner(input, init);
  };
  const out = collect();
  const res = await uploadYouTube(baseJob({ shape: "long", thumbDriveFileId: "cover1" }), { fetch: f, log: out.log });
  assert.equal(res.platformPostId, "yt123");
  assert.deepEqual(out.lines, ["job 42 thumbnail not set (network)"]);
});

// Instagram

const COVER_LINK = "https://drive.usercontent.google.com/download?id=cover1&export=download&confirm=t";
const VIDEO_LINK = "https://drive.usercontent.google.com/download?id=file1&export=download&confirm=t";

/**
 * The video and the cover each get their own link share (PERM-V, PERM-C). `containers` gives the status list
 * each container walks through; `createFails` makes that numbered container creation answer 400.
 */
function igFake({ containers = { C1: ["FINISHED"], C2: ["FINISHED"] }, coverShare = "ok", createFails = null, createAuthError = false } = {}) {
  const polls = {};
  let made = 0;
  return fakeFetch((url, init) => {
    const method = init.method || "GET";
    if (url.hostname === "www.googleapis.com") {
      if (url.pathname === "/drive/v3/files/file1/permissions" && method === "POST") return { body: { id: "PERM-V" } };
      if (url.pathname === "/drive/v3/files/cover1/permissions" && method === "POST") {
        return coverShare === "ok" ? { body: { id: "PERM-C" } } : { status: 403, body: { error: { message: "no sharing" } } };
      }
      if (method === "DELETE") return { status: 204 };
    }
    if (url.hostname === "graph.instagram.com" && url.pathname.endsWith("/EXT1/media") && method === "POST") {
      if (createAuthError) return { status: 400, body: { error: { message: "Invalid OAuth access token", code: 190 } } };
      made++;
      if (createFails === made) return { status: 400, body: { error: { message: "bad cover" } } };
      return { body: { id: `C${made}` } };
    }
    const m = url.pathname.match(/\/(C\d)$/);
    if (url.hostname === "graph.instagram.com" && m) {
      const list = containers[m[1]];
      polls[m[1]] = (polls[m[1]] || 0) + 1;
      return { body: { status_code: list[Math.min(polls[m[1]] - 1, list.length - 1)] } };
    }
    if (url.pathname.endsWith("/EXT1/media_publish")) return { body: { id: "MEDIA9" } };
    return { status: 404, body: { error: { message: "unhandled" } } };
  });
}

const igJob = (over = {}) => baseJob({ platform: "instagram", thumbDriveFileId: "cover1", ...over });
const creates = (f) => f.calls.filter((c) => c.url.pathname.endsWith("/EXT1/media"));
const unshares = (f) => f.calls.filter((c) => c.method === "DELETE").map((c) => c.url.pathname);

test("a Reel without a cover sends no cover_url and shares only the video", async () => {
  const f = igFake();
  await uploadInstagram(igJob({ thumbDriveFileId: null }), { fetch: f, sleep: noSleep });
  assert.equal("cover_url" in creates(f)[0].body, false);
  assert.equal(f.calls.filter((c) => c.url.pathname.endsWith("/permissions") && c.method === "POST").length, 1);
});

test("shares the cover by link, passes it as cover_url, and unshares video and cover before publishing", async () => {
  const f = igFake();
  const out = collect();
  const res = await uploadInstagram(igJob(), { fetch: f, sleep: noSleep, log: out.log });
  assert.equal(res.platformPostId, "MEDIA9");
  const [create] = creates(f);
  assert.equal(create.body.media_type, "REELS");
  assert.equal(create.body.video_url, VIDEO_LINK);
  assert.equal(create.body.cover_url, COVER_LINK);
  assert.equal(create.body.caption, "PRIVATE CAPTION");
  const share = f.calls.find((c) => c.url.pathname === "/drive/v3/files/cover1/permissions");
  assert.deepEqual(share.body, { type: "anyone", role: "reader" });
  assert.equal(share.headers.authorization, "Bearer DRIVE-SECRET");
  const order = f.calls
    .map((c) => (c.method === "DELETE" ? `unshare ${c.url.pathname}` : c.url.pathname.endsWith("/media_publish") ? "publish" : null))
    .filter(Boolean);
  assert.deepEqual(order, [
    "unshare /drive/v3/files/file1/permissions/PERM-V",
    "unshare /drive/v3/files/cover1/permissions/PERM-C",
    "publish",
  ]);
  assert.deepEqual(out.lines, []);
});

test("a Reel Instagram cannot process with the cover is made again without it, once, and published once", async () => {
  const f = igFake({ containers: { C1: ["ERROR"], C2: ["IN_PROGRESS", "FINISHED"] } });
  const out = collect();
  const res = await uploadInstagram(igJob(), { fetch: f, sleep: noSleep, log: out.log });
  assert.equal(res.platformPostId, "MEDIA9");
  const made = creates(f);
  assert.equal(made.length, 2);
  assert.equal(made[0].body.cover_url, COVER_LINK);
  assert.equal("cover_url" in made[1].body, false);
  const pubs = f.calls.filter((c) => c.url.pathname.endsWith("/media_publish"));
  assert.equal(pubs.length, 1);
  assert.equal(pubs[0].body.creation_id, "C2");
  assert.deepEqual(out.lines, ["job 42 cover not used (Instagram)"]);
  assert.equal(unshares(f).length, 2);
});

test("a container Instagram refuses with the cover is made again without it", async () => {
  const f = igFake({ createFails: 1 });
  const out = collect();
  const res = await uploadInstagram(igJob(), { fetch: f, sleep: noSleep, log: out.log });
  assert.equal(res.platformPostId, "MEDIA9");
  assert.equal(f.calls.find((c) => c.url.pathname.endsWith("/media_publish")).body.creation_id, "C2");
  assert.deepEqual(out.lines, ["job 42 cover not used (Instagram 400)"]);
});

test("a Reel that fails without the cover too fails the post, publishes nothing, and unshares both files", async () => {
  const f = igFake({ containers: { C1: ["ERROR"], C2: ["ERROR"] } });
  await assert.rejects(uploadInstagram(igJob(), { fetch: f, sleep: noSleep }), /Instagram could not process the video/);
  assert.equal(creates(f).length, 2);
  assert.equal(f.calls.some((c) => c.url.pathname.endsWith("/media_publish")), false);
  assert.equal(unshares(f).length, 2);
});

test("the 10 minute limit is not tried again without the cover", async () => {
  const f = igFake({ containers: { C1: ["IN_PROGRESS"] } });
  await assert.rejects(uploadInstagram(igJob(), { fetch: f, sleep: noSleep }), /Instagram took too long/);
  assert.equal(creates(f).length, 1);
  assert.equal(unshares(f).length, 2);
});

test("a token problem with the cover asks for reconnecting and is not tried again", async () => {
  const f = igFake({ createAuthError: true });
  await assert.rejects(uploadInstagram(igJob(), { fetch: f, sleep: noSleep }), (err) => err.reconnect === true);
  assert.equal(creates(f).length, 1);
  assert.equal(unshares(f).length, 2);
});

test("a cover Drive will not share is skipped: the Reel posts without it", async () => {
  const f = igFake({ coverShare: "fail" });
  const out = collect();
  const res = await uploadInstagram(igJob(), { fetch: f, sleep: noSleep, log: out.log });
  assert.equal(res.platformPostId, "MEDIA9");
  assert.equal(creates(f).length, 1);
  assert.equal("cover_url" in creates(f)[0].body, false);
  assert.deepEqual(out.lines, ["job 42 cover not used (Drive 403)"]);
  assert.deepEqual(unshares(f), ["/drive/v3/files/file1/permissions/PERM-V"]);
});

// Facebook

test("a Page reel with a cover posts as before: the reels upload has no documented cover field", async () => {
  const f = fakeFetch((url, init) => {
    if (url.pathname.startsWith("/drive/")) return { text: "BYTES" };
    if (url.pathname.endsWith("/EXT1/video_reels")) {
      const body = JSON.parse(init.body);
      if (body.upload_phase === "start") return { body: { video_id: "V7", upload_url: "https://rupload.facebook.com/video-upload/v23.0/V7" } };
      return { body: { success: true } };
    }
    if (url.hostname === "rupload.facebook.com") return { body: { success: true } };
    if (url.pathname.endsWith("/V7")) return { body: { status: { video_status: "ready" } } };
    return { status: 404, body: {} };
  });
  const res = await uploadFacebook(baseJob({ platform: "facebook", thumbDriveFileId: "cover1" }), { fetch: f, sleep: noSleep, log: () => {} });
  assert.equal(res.platformPostId, "V7");
  assert.equal(f.calls.some((c) => c.url.pathname.includes("cover1")), false);
  const finish = f.calls.find((c) => c.body?.upload_phase === "finish");
  assert.deepEqual(Object.keys(finish.body).sort(), ["description", "upload_phase", "video_id", "video_state"]);
});

// Entry point

test("runJob hands its log to the uploader, so a cover note reaches the Actions log", async () => {
  const f = fakeFetch((url, init) => {
    if (url.pathname === "/api/worker/jobs/42" && (init.method || "GET") === "GET") return { body: igJob() };
    return { body: { ok: true } };
  });
  const out = collect();
  const uploaders = {
    instagram: async (job, { log }) => {
      log(`job ${job.id} cover not used (Instagram 400)`);
      return { platformPostId: "M1" };
    },
  };
  const code = await runJob("42", { fetch: f, env: { PORTAL_URL: "https://portal.test", WORKER_SECRET: "WS" }, log: out.log, uploaders, sleep: noSleep });
  assert.equal(code, 0);
  assert.ok(out.lines.includes("job 42 cover not used (Instagram 400)"));
  assert.ok(out.lines.includes("job 42 ok"));
});
