// Reads the video (or pictures) straight from Google Drive, without saving anything to disk.
import { check } from "./common.js";

function mediaUrl(fileId) {
  return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
}

/** The whole file as a stream. */
export async function driveStream(job, fileId, { fetch }) {
  const res = await fetch(mediaUrl(fileId || job.driveFileId), { headers: { authorization: `Bearer ${job.driveToken}` } });
  await check("Google Drive", res, { reconnectOnAuth: false });
  return res.body;
}

/** Bytes start..end (inclusive) of the video. */
export async function driveRange(job, start, end, { fetch }) {
  const res = await fetch(mediaUrl(job.driveFileId), {
    headers: { authorization: `Bearer ${job.driveToken}`, range: `bytes=${start}-${end}` },
  });
  await check("Google Drive", res, { reconnectOnAuth: false });
  return new Uint8Array(await res.arrayBuffer());
}

/** Direct download link of a Drive file (works without login while the file is shared by link). */
export function directLink(fileId) {
  return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
}

/**
 * Share a file (the video, or one picture when fileId is given) with "anyone with the link" for a few minutes.
 * Returns the permission id to remove later.
 */
export async function shareByLink(job, { fetch, fileId = job.driveFileId }) {
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?fields=id`, {
    method: "POST",
    headers: { authorization: `Bearer ${job.driveToken}`, "content-type": "application/json" },
    body: JSON.stringify({ type: "anyone", role: "reader" }),
  });
  await check("Google Drive", res, { reconnectOnAuth: false });
  return (await res.json()).id;
}

export async function unshare(job, permissionId, { fetch, fileId = job.driveFileId }) {
  if (!permissionId) return;
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permissionId)}`,
    { method: "DELETE", headers: { authorization: `Bearer ${job.driveToken}` } }
  );
  await check("Google Drive", res, { reconnectOnAuth: false });
}

/** A small file (a thumbnail or a picture) as bytes. */
export async function driveBytes(job, fileId, { fetch }) {
  const res = await fetch(mediaUrl(fileId), { headers: { authorization: `Bearer ${job.driveToken}` } });
  await check("Google Drive", res, { reconnectOnAuth: false });
  return new Uint8Array(await res.arrayBuffer());
}
