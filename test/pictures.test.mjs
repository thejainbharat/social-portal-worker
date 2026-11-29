import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeFetch, baseJob, noSleep } from "./helpers.mjs";
import { uploadInstagram } from "../lib/upload/instagram.js";
import { uploadFacebook } from "../lib/upload/facebook.js";
import { runJob } from "../post.mjs";

// Carousels and photos from the Video Robot. Every network call is faked: no real Meta or Google call.
const IMAGES = [
  { driveFileId: "img1", sizeBytes: 100 },
  { driveFileId: "img2", sizeBytes: 200 },
  { driveFileId: "img3", sizeBytes: 300 },
];
const carouselJob = (over = {}) =>
  baseJob({ platform: "instagram", kind: "carousel", images: IMAGES, driveFileId: "img1", mimeType: "image/jpeg", shape: null, ...over });
const photoJob = (over = {}) =>
  baseJob({ platform: "instagram", kind: "photo", images: [IMAGES[0]], driveFileId: "img1", mimeType: "image/jpeg", shape: null, ...over });

const isShare = (c) => c.method === "POST" && c.url.pathname.endsWith("/permissions");
const isUnshare = (c) => c.method === "DELETE" && c.url.pathname.includes("/permissions/");
const isCreate = (c) => c.method === "POST" && c.url.pathname.endsWith("/EXT1/media");
const isPublish = (c) => c.url.pathname.endsWith("/EXT1/media_publish");

/** Instagram and Drive. statuses: container id -> list of status codes returned one after another. */
function igFake({ statuses = {}, publish = "ok" } = {}) {
  const polls = {};
  let child = 0;
  return fakeFetch((url, init) => {
    const method = init.method || "GET";
    const share = /^\/drive\/v3\/files\/([^/]+)\/permissions$/.exec(url.pathname);
    if (share && method === "POST") return { body: { id: `PERM-${share[1]}` } };
    if (url.pathname.includes("/permissions/") && method === "DELETE") return { status: 204 };
    if (url.hostname === "graph.instagram.com" && url.pathname.endsWith("/EXT1/media") && method === "POST") {
      const body = JSON.parse(init.body);
      if (body.media_type === "CAROUSEL") return { body: { id: "CAR1" } };
      if (body.is_carousel_item) return { body: { id: `K${++child}` } };
      return { body: { id: "PH1" } };
    }
    if (url.pathname.endsWith("/EXT1/media_publish")) {
      if (publish === "network") throw new TypeError("fetch failed");
      if (publish === "refused") return { status: 400, body: { error: { message: "media not ready" } } };
      return { body: { id: "MEDIA9" } };
    }
    const id = url.pathname.split("/").pop();
    if (url.hostname === "graph.instagram.com" && url.searchParams.get("fields") === "status_code") {
      const list = statuses[id] || ["FINISHED"];
      polls[id] = (polls[id] || 0) + 1;
      return { body: { status_code: list[Math.min(polls[id] - 1, list.length - 1)] } };
    }
    return { status: 404, body: { error: { message: "unhandled" } } };
  });
}

test("Instagram photo: shares the picture, one container with the link and caption, unshares, publishes", async () => {
  const f = igFake();
  const res = await uploadInstagram(photoJob(), { fetch: f, sleep: noSleep });
  assert.equal(res.platformPostId, "MEDIA9");
  const share = f.calls.find(isShare);
  assert.equal(share.url.pathname, "/drive/v3/files/img1/permissions");
  assert.deepEqual(share.body, { type: "anyone", role: "reader" });
  const creates = f.calls.filter(isCreate);
  assert.equal(creates.length, 1);
  assert.deepEqual(creates[0].body, {
    image_url: "https://drive.usercontent.google.com/download?id=img1&export=download&confirm=t",
    caption: "PRIVATE CAPTION",
  });
  assert.equal(f.calls.find(isPublish).body.creation_id, "PH1");
  const order = f.calls.map((c) => (isUnshare(c) ? "unshare" : isPublish(c) ? "publish" : null)).filter(Boolean);
  assert.deepEqual(order, ["unshare", "publish"]);
});

test("Instagram carousel: one child per picture in order, then the carousel with children and caption", async () => {
  const f = igFake({ statuses: { CAR1: ["IN_PROGRESS", "FINISHED"] } });
  const res = await uploadInstagram(carouselJob(), { fetch: f, sleep: noSleep });
  assert.equal(res.platformPostId, "MEDIA9");
  assert.deepEqual(f.calls.filter(isShare).map((c) => c.url.pathname), [
    "/drive/v3/files/img1/permissions",
    "/drive/v3/files/img2/permissions",
    "/drive/v3/files/img3/permissions",
  ]);
  const creates = f.calls.filter(isCreate).map((c) => c.body);
  assert.deepEqual(creates.slice(0, 3), ["img1", "img2", "img3"].map((id) => ({
    image_url: `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`,
    is_carousel_item: true,
  })));
  assert.deepEqual(creates[3], { media_type: "CAROUSEL", children: "K1,K2,K3", caption: "PRIVATE CAPTION" });
  // The children carry no caption; only the carousel does.
  assert.ok(creates.slice(0, 3).every((b) => b.caption === undefined));
  // Waited for the carousel to finish before publishing it.
  const carPolls = f.calls.filter((c) => c.url.pathname.endsWith("/CAR1"));
  assert.equal(carPolls.length, 2);
  assert.equal(f.calls.find(isPublish).body.creation_id, "CAR1");
  // Every picture goes back to private before the publish call.
  const unshares = f.calls.filter(isUnshare).map((c) => c.url.pathname);
  assert.deepEqual(unshares, [
    "/drive/v3/files/img1/permissions/PERM-img1",
    "/drive/v3/files/img2/permissions/PERM-img2",
    "/drive/v3/files/img3/permissions/PERM-img3",
  ]);
  const lastUnshare = f.calls.findLastIndex(isUnshare);
  assert.ok(lastUnshare < f.calls.findIndex(isPublish));
});

test("Instagram carousel: a picture Instagram cannot process stops before publishing, unshares all, may be retried", async () => {
  const f = igFake({ statuses: { K2: ["ERROR"] } });
  await assert.rejects(uploadInstagram(carouselJob(), { fetch: f, sleep: noSleep }), (e) => {
    assert.match(e.message, /Instagram could not process picture 2/);
    assert.ok(!e.committed);
    return true;
  });
  assert.equal(f.calls.filter(isUnshare).length, 3);
  assert.equal(f.calls.some(isPublish), false);
});

test("Instagram carousel: waits at most 10 minutes in all, then unshares", async () => {
  const f = igFake({ statuses: { K1: ["IN_PROGRESS"] } });
  let slept = 0;
  await assert.rejects(
    uploadInstagram(carouselJob(), { fetch: f, sleep: async (ms) => { slept += ms; } }),
    /Instagram took too long to process picture 1/
  );
  assert.ok(slept <= 10 * 60 * 1000 + 3000);
  assert.equal(f.calls.filter(isUnshare).length, 3);
});

test("Instagram pictures: a network error while publishing is marked as possibly posted", async () => {
  const f = igFake({ publish: "network" });
  await assert.rejects(uploadInstagram(carouselJob(), { fetch: f, sleep: noSleep }), (e) => e.committed === true);
});

test("Instagram pictures: a publish refused with an error answer is a normal failure", async () => {
  const f = igFake({ publish: "refused" });
  await assert.rejects(uploadInstagram(photoJob(), { fetch: f, sleep: noSleep }), (e) => !e.committed && /media not ready/.test(e.message));
});

test("Instagram pictures: a wrong picture count is refused before any call", async () => {
  const f = igFake();
  await assert.rejects(uploadInstagram(carouselJob({ images: [IMAGES[0]] }), { fetch: f, sleep: noSleep }), /2 to 10 pictures/);
  await assert.rejects(uploadInstagram(photoJob({ images: IMAGES }), { fetch: f, sleep: noSleep }), /exactly 1 picture/);
  assert.equal(f.calls.length, 0);
});

test("Instagram pictures: can stop before publishing, for a free check", async () => {
  const f = igFake();
  const res = await uploadInstagram(carouselJob(), { fetch: f, sleep: noSleep, skipPublish: true });
  assert.deepEqual(res, { platformPostId: null, containerId: "CAR1" });
  assert.equal(f.calls.some(isPublish), false);
  assert.equal(f.calls.filter(isUnshare).length, 3);
});

/** Facebook Page and Drive. */
function fbFake({ feed = "ok", photoFail = null, photo = "ok" } = {}) {
  let n = 0;
  return fakeFetch((url, init) => {
    const method = init.method || "GET";
    if (url.hostname === "www.googleapis.com" && url.searchParams.get("alt") === "media") {
      return { text: `JPEG-${url.pathname.split("/").pop()}` };
    }
    if (url.hostname === "graph.facebook.com" && url.pathname.endsWith("/EXT1/photos") && method === "POST") {
      n++;
      if (photoFail === n) return { status: 400, body: { error: { message: "bad picture" } } };
      if (photo === "network") throw new TypeError("fetch failed");
      if (init.body.get("published") === "true") return { body: { id: "PHOTO1", post_id: "EXT1_POST1" } };
      return { body: { id: `UNPUB${n}` } };
    }
    if (url.hostname === "graph.facebook.com" && url.pathname.endsWith("/EXT1/feed") && method === "POST") {
      if (feed === "network") throw new TypeError("fetch failed");
      return { body: { id: "EXT1_POST7" } };
    }
    return { status: 404, body: { error: { message: "unhandled" } } };
  });
}
const fbPhoto = (over = {}) => photoJob({ platform: "facebook", ...over });
const fbCarousel = (over = {}) => carouselJob({ platform: "facebook", ...over });

test("Facebook photo: the picture from Drive goes to the Page's photos with the caption, published", async () => {
  const f = fbFake();
  const res = await uploadFacebook(fbPhoto(), { fetch: f, sleep: noSleep });
  assert.equal(res.platformPostId, "EXT1_POST1");
  const dl = f.calls.find((c) => c.url.hostname === "www.googleapis.com");
  assert.equal(dl.url.pathname, "/drive/v3/files/img1");
  assert.equal(dl.headers.authorization, "Bearer DRIVE-SECRET");
  const up = f.calls.find((c) => c.url.pathname.endsWith("/EXT1/photos"));
  assert.equal(up.url.href, "https://graph.facebook.com/v23.0/EXT1/photos");
  assert.equal(up.headers.authorization, "Bearer ACCESS-SECRET");
  assert.equal(up.body.get("caption"), "PRIVATE CAPTION");
  assert.equal(up.body.get("published"), "true");
  const source = up.body.get("source");
  assert.equal(source.type, "image/jpeg");
  assert.equal(await source.text(), "JPEG-img1");
  assert.equal(f.calls.some((c) => c.url.pathname.endsWith("/feed")), false);
});

test("Facebook photo: a network error on the photo call is marked as possibly posted", async () => {
  const f = fbFake({ photo: "network" });
  await assert.rejects(uploadFacebook(fbPhoto(), { fetch: f, sleep: noSleep }), (e) => e.committed === true);
});

test("Facebook carousel: pictures uploaded unpublished in order, then one Page post with them attached", async () => {
  const f = fbFake();
  const res = await uploadFacebook(fbCarousel(), { fetch: f, sleep: noSleep });
  assert.equal(res.platformPostId, "EXT1_POST7");
  const ups = f.calls.filter((c) => c.url.pathname.endsWith("/EXT1/photos"));
  assert.equal(ups.length, 3);
  assert.ok(ups.every((c) => c.body.get("published") === "false" && c.body.get("caption") === null));
  assert.deepEqual(await Promise.all(ups.map((c) => c.body.get("source").text())), ["JPEG-img1", "JPEG-img2", "JPEG-img3"]);
  const feed = f.calls.find((c) => c.url.pathname.endsWith("/EXT1/feed"));
  assert.equal(feed.headers.authorization, "Bearer ACCESS-SECRET");
  assert.deepEqual(feed.body, {
    message: "PRIVATE CAPTION",
    attached_media: [{ media_fbid: "UNPUB1" }, { media_fbid: "UNPUB2" }, { media_fbid: "UNPUB3" }],
  });
});

test("Facebook carousel: a refused picture posts nothing and may be retried", async () => {
  const f = fbFake({ photoFail: 2 });
  await assert.rejects(uploadFacebook(fbCarousel(), { fetch: f, sleep: noSleep }), (e) => !e.committed && /bad picture/.test(e.message));
  assert.equal(f.calls.some((c) => c.url.pathname.endsWith("/feed")), false);
});

test("Facebook carousel: a network error on the Page post is marked as possibly posted", async () => {
  const f = fbFake({ feed: "network" });
  await assert.rejects(uploadFacebook(fbCarousel(), { fetch: f, sleep: noSleep }), (e) => e.committed === true);
});

const env = { PORTAL_URL: "https://portal.test", WORKER_SECRET: "WS" };

test("runJob posts a carousel end to end and reports the post id like a video", async () => {
  const ig = igFake();
  const lines = [];
  const f = fakeFetch(async (url, init) => {
    if (url.hostname === "portal.test" && (init.method || "GET") === "GET") return { body: carouselJob() };
    if (url.hostname === "portal.test") return { body: { ok: true } };
    const res = await ig(String(url), init);
    return { status: res.status, text: await res.text() };
  });
  const code = await runJob("42", { fetch: f, env, log: (l) => lines.push(l), sleep: noSleep });
  assert.equal(code, 0);
  const report = f.calls.find((c) => c.url.hostname === "portal.test" && c.method === "POST");
  assert.deepEqual(report.body, { ok: true, platformPostId: "MEDIA9" });
  const printed = lines.filter((l) => !l.startsWith("::add-mask::")).join("\n");
  assert.equal(printed, "job 42 ok");
});

test("runJob refuses a carousel on YouTube or TikTok without calling the uploader", async () => {
  for (const platform of ["youtube", "tiktok"]) {
    let called = false;
    const f = fakeFetch((url, init) => ((init.method || "GET") === "GET" ? { body: carouselJob({ platform }) } : { body: { ok: true } }));
    const uploaders = { [platform]: async () => { called = true; return { platformPostId: "x" }; } };
    await runJob("42", { fetch: f, env, log: () => {}, sleep: noSleep, uploaders });
    assert.equal(called, false);
    const report = f.calls[1].body;
    assert.equal(report.ok, false);
    assert.equal(report.committed, undefined);
    assert.match(report.error, /cannot be posted/);
  }
});
