// Shared helpers for every uploader.

export class UploadError extends Error {
  /** committed: the platform may already have published, so the portal must not retry. */
  constructor(message, { status = null, reconnect = false, committed = false } = {}) {
    super(message);
    this.name = "UploadError";
    this.status = status;
    this.reconnect = reconnect;
    this.committed = committed;
  }
}

// Meta answers a bad or expired token with HTTP 400 and error code 190 (102 on older endpoints).
const META_AUTH_CODES = [190, 102];

/** Throw UploadError for a non 2xx answer. A 401, or Meta's token error, means the account needs reconnecting. */
export async function check(platform, res, { reconnectOnAuth = true } = {}) {
  if (res.ok) return res;
  let data = null;
  try {
    data = await res.json();
  } catch {
    // no JSON body
  }
  // Facebook's upload host (rupload) puts its reason in debug_info instead of error.
  const msg = data?.error?.message || data?.error?.code || data?.debug_info?.message || data?.message || "";
  const authError = res.status === 401 || META_AUTH_CODES.includes(Number(data?.error?.code));
  throw new UploadError(`${platform} said: ${msg || `error ${res.status}`}`, { status: res.status, reconnect: reconnectOnAuth && authError });
}

export async function json(platform, res) {
  await check(platform, res);
  const text = await res.text();
  return text ? JSON.parse(text) : {};
}

/** Run fn; any error it throws is marked committed (the platform may already have published). */
export async function afterCommit(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err && typeof err === "object") err.committed = true;
    throw err;
  }
}

export const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
