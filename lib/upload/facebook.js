// Facebook Page Reels: start, upload streamed from Drive, finish as published, wait.
import { check, json, realSleep, UploadError, afterCommit } from "../common.js";
import { driveStream } from "../drive.js";

export const GRAPH = "https://graph.facebook.com/v23.0";
const POLL_MS = 10_000;
const MAX_WAIT_MS = 10 * 60 * 1000;

export async function uploadFacebook(job, { fetch, sleep = realSleep }) {
  const auth = { authorization: `Bearer ${job.accessToken}`, "content-type": "application/json" };
  const reels = `${GRAPH}/${job.externalId}/video_reels`;
  const start = await json("Facebook", await fetch(reels, { method: "POST", headers: auth, body: JSON.stringify({ upload_phase: "start" }) }));

  const body = await driveStream(job, job.driveFileId, { fetch });
  await check(
    "Facebook",
    await fetch(start.upload_url, {
      method: "POST",
      // Without Content-Length the stream goes chunked and Facebook answers 400 "Invalid Header format".
      headers: { authorization: `OAuth ${job.accessToken}`, offset: "0", file_size: String(job.sizeBytes), "content-length": String(job.sizeBytes) },
      body,
      duplex: "half",
    })
  );

  await json(
    "Facebook",
    await fetch(reels, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ upload_phase: "finish", video_id: start.video_id, video_state: "PUBLISHED", description: job.caption || "" }),
    })
  );

  // From here Facebook has been told to publish: any error means it may already be live.
  return afterCommit(async () => {
  let waited = 0;
  for (;;) {
    const data = await json(
      "Facebook",
      await fetch(`${GRAPH}/${start.video_id}?fields=status`, { headers: { authorization: `Bearer ${job.accessToken}` } })
    );
    const st = data.status || {};
    if (st.video_status === "error" || st.publishing_phase?.status === "error") throw new UploadError("Facebook could not process the video.");
    if (st.publishing_phase?.status === "complete" || st.video_status === "ready") break;
    if (waited >= MAX_WAIT_MS) throw new UploadError("Facebook took too long to process the video.");
    await sleep(POLL_MS);
    waited += POLL_MS;
  }
  return { platformPostId: start.video_id };
  });
}
