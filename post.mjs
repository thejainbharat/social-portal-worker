// Entry point: node post.mjs <jobId>
// Fetches one posting job from the portal, streams the video (or pictures) from Drive to the platform, reports back.
// Logs print only "job <id> ok", "job <id> failed" and short notes such as "job <id> cover not used (Instagram 400)":
// never tokens, captions, file names or account ids.
import { getJob, report } from "./lib/portal.js";
import { uploadYouTube } from "./lib/upload/youtube.js";
import { uploadInstagram } from "./lib/upload/instagram.js";
import { uploadTikTok } from "./lib/upload/tiktok.js";
import { uploadFacebook } from "./lib/upload/facebook.js";

export const UPLOADERS = { youtube: uploadYouTube, instagram: uploadInstagram, tiktok: uploadTikTok, facebook: uploadFacebook };
/** Carousels and photos go to Instagram and Facebook only. */
export const PICTURE_PLATFORMS = ["instagram", "facebook"];

export async function runJob(jobId, { fetch = globalThis.fetch, env = process.env, log = console.log, uploaders = UPLOADERS, sleep } = {}) {
  if (!/^\d+$/.test(String(jobId))) {
    log("job ? bad id");
    return 1;
  }
  let job;
  try {
    job = await getJob(jobId, { fetch, env });
  } catch {
    log(`job ${jobId} could not be fetched`);
    return 1;
  }
  for (const secret of [job.accessToken, job.driveToken]) if (secret) log(`::add-mask::${secret}`);

  let result;
  try {
    const upload = uploaders[job.platform];
    if (!upload) throw Object.assign(new Error(`No uploader for ${job.platform}.`), { name: "UploadError" });
    if ((job.kind === "carousel" || job.kind === "photo") && !PICTURE_PLATFORMS.includes(job.platform)) {
      throw Object.assign(new Error(`A ${job.kind} cannot be posted on ${job.platform}.`), { name: "UploadError" });
    }
    // log: uploaders may add one short note (a cover or thumbnail that was skipped), never tokens or captions.
    const done = await upload(job, { fetch, sleep, log });
    result = { ok: true, platformPostId: done.platformPostId };
    if (done.needsYou) result.needsYou = true;
    log(`job ${jobId} ok`);
  } catch (err) {
    result = { ok: false, error: String(err?.message || "Upload failed.").slice(0, 300) };
    if (err?.reconnect) result.reconnect = true;
    if (err?.committed) result.committed = true;
    log(`job ${jobId} failed`);
  }

  try {
    await report(jobId, result, { fetch, env, sleep });
    return 0;
  } catch {
    log(`job ${jobId} report failed`);
    return 1;
  }
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop());
if (isMain) {
  runJob(process.argv[2]).then((code) => process.exit(code));
}
