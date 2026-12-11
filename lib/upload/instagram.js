// Instagram with Instagram Login: Reels, photos and carousels. Instagram only accepts a link to the file here, so
// each Drive file is shared by link for the few minutes Instagram needs to fetch it, then the sharing is removed
// and the post published. A Reel with a cover (the job's thumbDriveFileId) shares the cover the same way and
// passes it as cover_url; the cover is best effort and never fails the post.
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
    if (budget.waited >= MAX_WAIT_MS) throw Object.assign(new UploadError(`Instagram took too long to process ${what}.`), { timedOut: true });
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

/**
 * Publish a finished container. Instagram can answer media_publish with an error (9 to 11 Dec 2026: "Application
 * request limit reached") and still publish: the portal then retried and Nora's carousels went up 5 to 7 times.
 * So after any failed answer the container is checked: PUBLISHED means it is live (success); still FINISHED means
 * it did not publish (a normal error, safe to retry); anything else, or a check that fails, is marked committed
 * so the portal never sends it again by itself.
 */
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
  let publishError;
  try {
    const published = await json("Instagram", res);
    return { platformPostId: published.id };
  } catch (err) {
    if (err?.reconnect) throw err; // a token problem: nothing was published
    publishError = err;
  }
  let state = null;
  try {
    const status = await json(
      "Instagram",
      await fetch(`${GRAPH}/${containerId}?fields=status_code`, { headers: { authorization: `Bearer ${job.accessToken}` } })
    );
    state = status.status_code || null;
  } catch {
    // The check failed too (often the same request limit): unknown, so treat it as possibly live.
  }
  if (state === "PUBLISHED") return { platformPostId: await latestMediaId(job, { fetch }) };
  if (state === "FINISHED") throw publishError;
  publishError.committed = true;
  throw publishError;
}

/** The id of the account's newest post, or null: used only after a publish that answered with an error. */
async function latestMediaId(job, { fetch }) {
  try {
    const data = await json(
      "Instagram",
      await fetch(`${GRAPH}/${job.externalId}/media?fields=id&limit=1`, { headers: { authorization: `Bearer ${job.accessToken}` } })
    );
    return data?.data?.[0]?.id || null;
  } catch {
    return null;
  }
}

export function isPictureJob(job) {
  return job.kind === "carousel" || job.kind === "photo";
}

const noLog = () => {};

/** A short, safe reason for a log line: the platform and HTTP status only, never a message, id or token. */
function shortReason(err) {
  const where = /^Google Drive/.test(String(err?.message || "")) ? "Drive" : "Instagram";
  return err?.status ? `${where} ${err.status}` : err?.name === "UploadError" ? where : "network";
}

/** Share the cover by link. Returns the permission id, or null (the Reel then posts without a cover). */
async function shareCover(job, { fetch, log }) {
  if (!job.thumbDriveFileId) return null;
  try {
    return await shareByLink(job, { fetch, fileId: job.thumbDriveFileId });
  } catch (err) {
    log(`job ${job.id} cover not used (${shortReason(err)})`);
    return null;
  }
}

/** An error worth one more try without the cover: anything but a token problem or the 10 minute limit. */
function coverMayBeTheCause(err) {
  return !err?.reconnect && !err?.timedOut;
}

export async function uploadInstagram(job, { fetch, sleep = realSleep, skipPublish = false, log = noLog }) {
  if (isPictureJob(job)) return uploadInstagramPictures(job, { fetch, sleep, skipPublish });
  const permissionId = await shareByLink(job, { fetch });
  let coverPermissionId = null;
  let containerId;
  try {
    coverPermissionId = await shareCover(job, { fetch, log });
    const reel = { media_type: "REELS", video_url: directLink(job.driveFileId), caption: job.caption || "" };
    // One budget for both tries, so a Reel never waits longer than 10 minutes in all.
    const budget = { waited: 0 };
    const make = async (body) => {
      const id = await createContainer(job, body, { fetch });
      await waitUntilProcessed(job, id, { fetch, sleep, budget });
      return id;
    };
    if (coverPermissionId) {
      try {
        containerId = await make({ ...reel, cover_url: directLink(job.thumbDriveFileId) });
      } catch (err) {
        if (!coverMayBeTheCause(err)) throw err;
        // Nothing is published yet, so a fresh container without the cover is safe.
        log(`job ${job.id} cover not used (${shortReason(err)})`);
        containerId = await make(reel);
      }
    } else {
      containerId = await make(reel);
    }
  } finally {
    // Instagram has its own copy once processing finished (or failed); the Drive files go back to private.
    await unshare(job, permissionId, { fetch }).catch(() => {});
    if (coverPermissionId) await unshare(job, coverPermissionId, { fetch, fileId: job.thumbDriveFileId }).catch(() => {});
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
