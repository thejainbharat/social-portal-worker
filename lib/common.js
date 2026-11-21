// Shared helpers for every uploader.

export class UploadError extends Error {
  constructor(message, { status = null, reconnect = false } = {}) {
    super(message);
    this.name = "UploadError";
    this.status = status;
    this.reconnect = reconnect;
  }
}

/** Throw UploadError for a non 2xx answer. 401 means the account needs reconnecting. */
export async function check(platform, res) {
  if (res.ok) return res;
  let msg = "";
  try {
    const data = await res.json();
    msg = data?.error?.message || data?.error?.code || data?.message || "";
  } catch {
    // no JSON body
  }
  throw new UploadError(`${platform} said: ${msg || `error ${res.status}`}`, { status: res.status, reconnect: res.status === 401 });
}

export async function json(platform, res) {
  await check(platform, res);
  const text = await res.text();
  return text ? JSON.parse(text) : {};
}

export const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
