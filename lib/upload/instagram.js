// Instagram Reels with Instagram Login: resumable upload streamed from Drive, wait, then publish.
import { check, json, realSleep, UploadError } from "../common.js";
import { driveStream } from "../drive.js";

export const GRAPH = "https://graph.instagram.com/v23.0";
const POLL_MS = 10_000;
const MAX_WAIT_MS = 10 * 60 * 1000;

export async function uploadInstagram(job, { fetch, sleep = realSleep, skipPublish = false }) {
  const auth = { authorization: `Bearer ${job.accessToken}`, "content-type": "application/json" };
  const container = await json(
    "Instagram",
    await fetch(`${GRAPH}/${job.externalId}/media`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ media_type: "REELS", upload_type: "resumable", caption: job.caption || "" }),
    })
  );
  if (!container.uri) throw new UploadError("Instagram refused the direct upload.");

  const body = await driveStream(job, job.driveFileId, { fetch });
  await check(
    "Instagram",
    await fetch(container.uri, {
      method: "POST",
      headers: { authorization: `OAuth ${job.accessToken}`, offset: "0", file_size: String(job.sizeBytes) },
      body,
      duplex: "half",
    })
  );

  let waited = 0;
  for (;;) {
    const status = await json(
      "Instagram",
      await fetch(`${GRAPH}/${container.id}?fields=status_code`, { headers: { authorization: `Bearer ${job.accessToken}` } })
    );
    if (status.status_code === "FINISHED") break;
    if (status.status_code === "ERROR" || status.status_code === "EXPIRED") {
      throw new UploadError("Instagram could not process the video.");
    }
    if (waited >= MAX_WAIT_MS) throw new UploadError("Instagram took too long to process the video.");
    await sleep(POLL_MS);
    waited += POLL_MS;
  }

  if (skipPublish) return { platformPostId: null, containerId: container.id };
  let res;
  try {
    res = await fetch(`${GRAPH}/${job.externalId}/media_publish`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ creation_id: container.id }),
    });
  } catch (err) {
    // The request may have reached Instagram before the connection dropped.
    err.committed = true;
    throw err;
  }
  const published = await json("Instagram", res);
  return { platformPostId: published.id };
}
