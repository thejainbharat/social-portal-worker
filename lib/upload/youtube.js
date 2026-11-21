// YouTube resumable upload, streamed from Drive. Used once Google's API audit has passed.
import { check, json } from "../common.js";
import { driveStream, driveBytes } from "../drive.js";

export async function uploadYouTube(job, { fetch }) {
  const init = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: {
      authorization: `Bearer ${job.accessToken}`,
      "content-type": "application/json; charset=UTF-8",
      "x-upload-content-length": String(job.sizeBytes),
      "x-upload-content-type": job.mimeType || "video/mp4",
    },
    body: JSON.stringify({
      snippet: { title: job.title, description: job.caption || "", categoryId: "22" },
      status: { privacyStatus: "public", selfDeclaredMadeForKids: false },
    }),
  });
  await check("YouTube", init);
  const location = init.headers.get("location");
  if (!location) throw new Error("YouTube did not give an upload address.");

  const body = await driveStream(job, job.driveFileId, { fetch });
  const put = await fetch(location, {
    method: "PUT",
    headers: { authorization: `Bearer ${job.accessToken}`, "content-length": String(job.sizeBytes), "content-type": job.mimeType || "video/mp4" },
    body,
    duplex: "half",
  });
  const video = await json("YouTube", put);

  if (job.shape === "long" && job.thumbDriveFileId) {
    try {
      const bytes = await driveBytes(job, job.thumbDriveFileId, { fetch });
      const res = await fetch(
        `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(video.id)}&uploadType=media`,
        { method: "POST", headers: { authorization: `Bearer ${job.accessToken}`, "content-type": "image/jpeg" }, body: bytes }
      );
      await check("YouTube", res);
    } catch {
      // The video is up; a missing thumbnail is not worth failing the post over.
    }
  }
  return { platformPostId: video.id };
}
