import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeFetch, baseJob } from "./helpers.mjs";
import { uploadYouTube } from "../lib/upload/youtube.js";

function youtubeFake() {
  return fakeFetch((url, init) => {
    if (url.hostname === "www.googleapis.com" && url.pathname.startsWith("/drive/")) return { text: "VIDEOBYTES", headers: { "content-type": "video/mp4" } };
    if (url.pathname === "/upload/youtube/v3/videos" && init.method === "POST") {
      return { body: {}, headers: { location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=U1" } };
    }
    if (url.searchParams.get("upload_id") === "U1" && init.method === "PUT") return { body: { id: "yt123" } };
    if (url.pathname === "/upload/youtube/v3/thumbnails/set") return { body: {} };
    return { status: 404, body: { error: { message: "unhandled" } } };
  });
}

test("uploads with title, caption and public privacy, then streams the file", async () => {
  const f = youtubeFake();
  const res = await uploadYouTube(baseJob(), { fetch: f });
  assert.equal(res.platformPostId, "yt123");
  const init = f.calls.find((c) => c.url.pathname === "/upload/youtube/v3/videos" && c.method === "POST");
  assert.equal(init.url.searchParams.get("uploadType"), "resumable");
  assert.equal(init.body.snippet.title, "My title");
  assert.equal(init.body.snippet.description, "PRIVATE CAPTION");
  assert.equal(init.body.status.privacyStatus, "public");
  assert.equal(init.headers.authorization, "Bearer ACCESS-SECRET");
  assert.equal(init.headers["x-upload-content-length"], "3000");
  const put = f.calls.find((c) => c.method === "PUT");
  assert.equal(put.headers["content-length"], "3000");
  assert.equal(put.duplex, "half");
  const drive = f.calls.find((c) => c.url.pathname.startsWith("/drive/"));
  assert.equal(drive.url.searchParams.get("alt"), "media");
  assert.equal(drive.headers.authorization, "Bearer DRIVE-SECRET");
});

test("sets the thumbnail for a long video", async () => {
  const f = youtubeFake();
  await uploadYouTube(baseJob({ shape: "long", thumbDriveFileId: "thumb1" }), { fetch: f });
  const thumb = f.calls.find((c) => c.url.pathname === "/upload/youtube/v3/thumbnails/set");
  assert.equal(thumb.url.searchParams.get("videoId"), "yt123");
});

test("a failed thumbnail does not fail the post", async () => {
  const f = fakeFetch((url, init) => {
    if (url.pathname.startsWith("/drive/")) return { text: "X" };
    if (url.pathname === "/upload/youtube/v3/videos" && init.method === "POST") return { body: {}, headers: { location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=U1" } };
    if (init.method === "PUT") return { body: { id: "yt9" } };
    return { status: 403, body: { error: { message: "no thumbnails" } } };
  });
  const res = await uploadYouTube(baseJob({ shape: "long", thumbDriveFileId: "t" }), { fetch: f });
  assert.equal(res.platformPostId, "yt9");
});

test("a 401 asks for reconnecting", async () => {
  const f = fakeFetch(() => ({ status: 401, body: { error: { message: "Invalid Credentials" } } }));
  await assert.rejects(uploadYouTube(baseJob(), { fetch: f }), (err) => err.reconnect === true && err.name === "UploadError");
});
