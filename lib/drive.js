// Reads the video straight from Google Drive, without saving it to disk.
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

/** A small file (a thumbnail) as bytes. */
export async function driveBytes(job, fileId, { fetch }) {
  const res = await fetch(mediaUrl(fileId), { headers: { authorization: `Bearer ${job.driveToken}` } });
  await check("Google Drive", res, { reconnectOnAuth: false });
  return new Uint8Array(await res.arrayBuffer());
}
