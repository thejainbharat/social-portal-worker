// TikTok Direct Post with FILE_UPLOAD: chunks are read from Drive by byte range and sent in order.
// Until TikTok approves the app, posts go up private (SELF_ONLY) and Bharat finishes them in the TikTok app.
import { realSleep, UploadError, afterCommit } from "../common.js";
import { driveRange } from "../drive.js";

const API = "https://open.tiktokapis.com/v2/post/publish";
export const CHUNK = 10 * 1024 * 1024;
const POLL_MS = 10_000;
const MAX_WAIT_MS = 10 * 60 * 1000;

async function call(fetch, token, path, body) {
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=UTF-8" },
    body: JSON.stringify(body || {}),
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    // no JSON
  }
  const code = data?.error?.code;
  if (!res.ok || (code && code !== "ok")) {
    const reconnect = res.status === 401 || code === "access_token_invalid" || code === "scope_not_authorized";
    throw new UploadError(`TikTok said: ${data?.error?.message || code || `error ${res.status}`}`, { status: res.status, reconnect });
  }
  return data.data || {};
}

/** Chunk plan: whole chunks of 10 MB, the last chunk takes the remainder; under 10 MB is one chunk. */
export function chunkPlan(size) {
  if (size <= CHUNK) return { chunkSize: size, count: 1 };
  return { chunkSize: CHUNK, count: Math.floor(size / CHUNK) };
}

export async function uploadTikTok(job, { fetch, sleep = realSleep }) {
  const info = await call(fetch, job.accessToken, "/creator_info/query/");
  const options = info.privacy_level_options || [];
  const goPublic = job.tiktokPublic && options.includes("PUBLIC_TO_EVERYONE");
  const privacy = goPublic ? "PUBLIC_TO_EVERYONE" : "SELF_ONLY";

  const size = Number(job.sizeBytes);
  const { chunkSize, count } = chunkPlan(size);
  const init = await call(fetch, job.accessToken, "/video/init/", {
    post_info: { title: (job.caption || job.title || "").slice(0, 2200), privacy_level: privacy },
    source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: chunkSize, total_chunk_count: count },
  });

  for (let i = 0; i < count; i++) {
    const start = i * chunkSize;
    const end = i === count - 1 ? size - 1 : start + chunkSize - 1;
    const bytes = await driveRange(job, start, end, { fetch });
    const res = await fetch(init.upload_url, {
      method: "PUT",
      headers: {
        "content-type": job.mimeType || "video/mp4",
        "content-length": String(end - start + 1),
        "content-range": `bytes ${start}-${end}/${size}`,
      },
      body: bytes,
    });
    if (!res.ok) throw new UploadError(`TikTok said: upload part ${i + 1} failed (${res.status})`, { status: res.status });
  }

  // Every chunk is up, so TikTok publishes on its own: any error from here means it may already be live.
  return afterCommit(async () => {
  let waited = 0;
  for (;;) {
    const st = await call(fetch, job.accessToken, "/status/fetch/", { publish_id: init.publish_id });
    if (st.status === "PUBLISH_COMPLETE") break;
    if (st.status === "FAILED") throw new UploadError(`TikTok could not publish the video${st.fail_reason ? `: ${st.fail_reason}` : "."}`);
    if (waited >= MAX_WAIT_MS) throw new UploadError("TikTok took too long to publish the video.");
    await sleep(POLL_MS);
    waited += POLL_MS;
  }
  return { platformPostId: init.publish_id, needsYou: !goPublic };
  });
}
