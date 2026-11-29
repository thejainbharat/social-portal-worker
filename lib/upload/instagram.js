// Instagram with Instagram Login: Reels, photos and carousels. Instagram only accepts a link to the file here, so
// each Drive file is shared by link for the few minutes Instagram needs to fetch it, then the sharing is removed
// and the post published.
import { json, realSleep, UploadError } from "../common.js";
import { shareByLink, unshare, directLink } from "../drive.js";

export const GRAPH = "https://graph.instagram.com/v23.0";
const POLL_MS = 10_000;
const PICTURE_POLL_MS = 3_000;
const MAX_WAIT_MS = 10 * 60 * 1000;

/**
 * Wait until a container is FINISHED. `budget` is shared by every container of one post, so a carousel never
 * waits longer than 10 minutes in all. `what` names the file in the error ("the video", "picture 2").
 */
async function waitUntilProcessed(job, containerId, { fetch, sleep, budget = { waited: 0 }, what = "the video", pollMs = POLL_MS }) {
  for (;;) {
    const status = await json(
      "Instagram",
      await fetch(`${GRAPH}/${containerId}?fields=status_code`, { headers: { authorization: `Bearer ${job.accessToken}` } })
    );
    if (status.status_code === "FINISHED") return;
    if (status.status_code === "ERROR" || status.status_code === "EXPIRED") throw new UploadError(`Instagram could not process ${what}.`);
    if (budget.waited >= MAX_WAIT_MS) throw new UploadError(`Instagram took too long to process ${what}.`);
    await sleep(pollMs);
    budget.waited += pollMs;
  }
}

async function createContainer(job, body, { fetch }) {
  const created = await json(
    "Instagram",
    await fetch(`${GRAPH}/${job.externalId}/media`, {
      method: "POST",
      headers: { authorization: `Bearer ${job.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  );
  return created.id;
}

/** Publish a finished container. A request that may have reached Instagram is marked committed (never retried). */
async function publish(job, containerId, { fetch }) {
  let res;
  try {
    res = await fetch(`${GRAPH}/${job.externalId}/media_publish`, {
      method: "POST",
      headers: { authorization: `Bearer ${job.accessToken}`, "content-type": "application/json" },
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

export function isPictureJob(job) {
  return job.kind === "carousel" || job.kind === "photo";
}

export async function uploadInstagram(job, { fetch, sleep = realSleep, skipPublish = false }) {
  if (isPictureJob(job)) return uploadInstagramPictures(job, { fetch, sleep, skipPublish });
  const permissionId = await shareByLink(job, { fetch });
  let containerId;
  try {
    containerId = await createContainer(
      job,
      { media_type: "REELS", video_url: directLink(job.driveFileId), caption: job.caption || "" },
      { fetch }
    );
    await waitUntilProcessed(job, containerId, { fetch, sleep });
  } finally {
    // Instagram has its own copy once processing finished (or failed); the Drive file goes back to private.
    await unshare(job, permissionId, { fetch }).catch(() => {});
  }

  if (skipPublish) return { platformPostId: null, containerId };
  return publish(job, containerId, { fetch });
}

/**
 * A photo (one picture) or a carousel (2 to 10 pictures, in order). Photo: one container with the picture and
 * the caption. Carousel: one child container per picture, then a CAROUSEL container with the children and the
 * caption. Every picture is shared by link only until Instagram has finished with it.
 */
export async function uploadInstagramPictures(job, { fetch, sleep = realSleep, skipPublish = false }) {
  const images = job.images || [];
  const carousel = job.kind === "carousel";
  if (carousel ? images.length < 2 || images.length > 10 : images.length !== 1) {
    throw new UploadError(carousel ? "A carousel needs 2 to 10 pictures." : "A photo post needs exactly 1 picture.");
  }
  const budget = { waited: 0 };
  const wait = (id, what) => waitUntilProcessed(job, id, { fetch, sleep, budget, what, pollMs: PICTURE_POLL_MS });
  const shared = [];
  let containerId;
  try {
    for (const img of images) {
      shared.push({ fileId: img.driveFileId, permissionId: await shareByLink(job, { fetch, fileId: img.driveFileId }) });
    }
    if (carousel) {
      const children = [];
      for (let i = 0; i < images.length; i++) {
        const child = await createContainer(job, { image_url: directLink(images[i].driveFileId), is_carousel_item: true }, { fetch });
        await wait(child, `picture ${i + 1}`);
        children.push(child);
      }
      containerId = await createContainer(job, { media_type: "CAROUSEL", children: children.join(","), caption: job.caption || "" }, { fetch });
      await wait(containerId, "the carousel");
    } else {
      containerId = await createContainer(job, { image_url: directLink(images[0].driveFileId), caption: job.caption || "" }, { fetch });
      await wait(containerId, "the picture");
    }
  } finally {
    // Instagram has its own copies once processing finished (or failed); every picture goes back to private.
    for (const s of shared) await unshare(job, s.permissionId, { fetch, fileId: s.fileId }).catch(() => {});
  }

  if (skipPublish) return { platformPostId: null, containerId };
  return publish(job, containerId, { fetch });
}
