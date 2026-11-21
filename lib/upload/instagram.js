// Instagram Reels with Instagram Login. Instagram only accepts a link to the video here, so the Drive file is
// shared by link for the few minutes Instagram needs to fetch it, then the sharing is removed and the Reel published.
import { json, realSleep, UploadError } from "../common.js";
import { shareByLink, unshare, directLink } from "../drive.js";

export const GRAPH = "https://graph.instagram.com/v23.0";
const POLL_MS = 10_000;
const MAX_WAIT_MS = 10 * 60 * 1000;

async function waitUntilProcessed(job, containerId, { fetch, sleep }) {
  let waited = 0;
  for (;;) {
    const status = await json(
      "Instagram",
      await fetch(`${GRAPH}/${containerId}?fields=status_code`, { headers: { authorization: `Bearer ${job.accessToken}` } })
    );
    if (status.status_code === "FINISHED") return;
    if (status.status_code === "ERROR" || status.status_code === "EXPIRED") throw new UploadError("Instagram could not process the video.");
    if (waited >= MAX_WAIT_MS) throw new UploadError("Instagram took too long to process the video.");
    await sleep(POLL_MS);
    waited += POLL_MS;
  }
}

export async function uploadInstagram(job, { fetch, sleep = realSleep, skipPublish = false }) {
  const auth = { authorization: `Bearer ${job.accessToken}`, "content-type": "application/json" };
  const permissionId = await shareByLink(job, { fetch });
  let containerId;
  try {
    const container = await json(
      "Instagram",
      await fetch(`${GRAPH}/${job.externalId}/media`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ media_type: "REELS", video_url: directLink(job.driveFileId), caption: job.caption || "" }),
      })
    );
    containerId = container.id;
    await waitUntilProcessed(job, containerId, { fetch, sleep });
  } finally {
    // Instagram has its own copy once processing finished (or failed); the Drive file goes back to private.
    await unshare(job, permissionId, { fetch }).catch(() => {});
  }

  if (skipPublish) return { platformPostId: null, containerId };
  let res;
  try {
    res = await fetch(`${GRAPH}/${job.externalId}/media_publish`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ creation_id: containerId }),
    });
  } catch (err) {
    // The request may have reached Instagram before the connection dropped.
    err.committed = true;
    throw err;
  }
  const published = await json("Instagram", res);
  return { platformPostId: published.id };
}
