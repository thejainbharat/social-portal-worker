// Facebook Pages: Reels (start, upload streamed from Drive, finish as published, wait), photos and carousels.
import { check, json, realSleep, UploadError, afterCommit } from "../common.js";
import { driveStream, driveBytes } from "../drive.js";

export const GRAPH = "https://graph.facebook.com/v23.0";
const POLL_MS = 10_000;
const MAX_WAIT_MS = 10 * 60 * 1000;

export async function uploadFacebook(job, { fetch, sleep = realSleep }) {
  if (job.kind === "carousel" || job.kind === "photo") return uploadFacebookPictures(job, { fetch });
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

/** A picture from Drive as the multipart form the Page photos call takes, with extra fields. */
async function photoForm(job, img, fields, { fetch }) {
  const bytes = await driveBytes(job, img.driveFileId, { fetch });
  const form = new FormData();
  form.append("source", new Blob([bytes], { type: "image/jpeg" }), "picture.jpg");
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return form;
}

function postPhoto(job, form, { fetch }) {
  return fetch(`${GRAPH}/${job.externalId}/photos`, { method: "POST", headers: { authorization: `Bearer ${job.accessToken}` }, body: form });
}

/** A publishing call: a request that may have reached Facebook is marked committed (never retried). */
async function publishing(request) {
  try {
    return await request();
  } catch (err) {
    if (err && typeof err === "object") err.committed = true;
    throw err;
  }
}

/**
 * Photo: one published Page photo with the caption. Carousel: every picture uploaded unpublished (invisible),
 * then one Page post with the caption and the pictures attached in order. Returns the post id
 * ("<page id>_<post id>").
 */
export async function uploadFacebookPictures(job, { fetch }) {
  const images = job.images || [];
  const carousel = job.kind === "carousel";
  if (carousel ? images.length < 2 || images.length > 10 : images.length !== 1) {
    throw new UploadError(carousel ? "A carousel needs 2 to 10 pictures." : "A photo post needs exactly 1 picture.");
  }
  if (!carousel) {
    const form = await photoForm(job, images[0], { caption: job.caption || "", published: "true" }, { fetch });
    const photo = await json("Facebook", await publishing(() => postPhoto(job, form, { fetch })));
    return { platformPostId: photo.post_id || photo.id };
  }

  const ids = [];
  for (const img of images) {
    // Unpublished pictures are not shown anywhere, so a failure here posts nothing and may be tried again.
    const form = await photoForm(job, img, { published: "false" }, { fetch });
    ids.push((await json("Facebook", await postPhoto(job, form, { fetch }))).id);
  }
  const res = await publishing(() =>
    fetch(`${GRAPH}/${job.externalId}/feed`, {
      method: "POST",
      headers: { authorization: `Bearer ${job.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ message: job.caption || "", attached_media: ids.map((id) => ({ media_fbid: id })) }),
    })
  );
  return { platformPostId: (await json("Facebook", res)).id };
}
