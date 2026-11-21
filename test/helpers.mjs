// Fake fetch for worker tests. handler(url: URL, init) returns { status?, body?, text?, headers? }.
export function fakeFetch(handler) {
  const calls = [];
  const fn = async (input, init = {}) => {
    const url = new URL(String(input));
    const headers = {};
    for (const [k, v] of Object.entries(init.headers || {})) headers[k.toLowerCase()] = v;
    let body = init.body;
    if (body && typeof body.getReader === "function") body = "[stream]";
    else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) body = `[bytes ${body.byteLength}]`;
    else if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        // stays a string
      }
    }
    calls.push({ url, method: init.method || "GET", headers, body, duplex: init.duplex });
    const res = (await handler(url, init, calls.length)) || {};
    const status = res.status ?? 200;
    const text = res.text ?? (res.body === undefined ? "" : JSON.stringify(res.body));
    return new Response(status === 204 ? null : text, { status, headers: { "content-type": "application/json", ...(res.headers || {}) } });
  };
  fn.calls = calls;
  return fn;
}

export const noSleep = async () => {};

export function baseJob(over = {}) {
  return {
    id: 42,
    platform: "youtube",
    accessToken: "ACCESS-SECRET",
    externalId: "EXT1",
    driveToken: "DRIVE-SECRET",
    driveFileId: "file1",
    sizeBytes: 3000,
    mimeType: "video/mp4",
    title: "My title",
    caption: "PRIVATE CAPTION",
    thumbDriveFileId: null,
    shape: "short",
    tiktokPublic: false,
    ...over,
  };
}
