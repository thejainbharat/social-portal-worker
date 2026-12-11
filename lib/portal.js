// Talks to the portal: fetch one job, report its result.

function headers(env) {
  return { authorization: `Bearer ${env.WORKER_SECRET}`, "content-type": "application/json" };
}

/**
 * Fetch the job. A network error or a 5xx answer is tried again (3 tries, waits 5 s then 15 s): on 10 Dec 2026 a
 * long video and two carousels failed on one lost fetch and never posted. A 4xx answer (not allowed, post not
 * waiting, account needs reconnecting) is final. The error message carries the portal's own short reason, never a token.
 */
export async function getJob(jobId, { fetch, env, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), tries = 3 }) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(i === 1 ? 5000 : 15000);
    let res;
    try {
      res = await fetch(`${env.PORTAL_URL}/api/worker/jobs/${jobId}`, { headers: headers(env) });
    } catch (err) {
      last = new Error(`portal job fetch failed (${String(err?.cause?.code || err?.name || "network").slice(0, 40)})`);
      continue;
    }
    if (res.ok) return res.json();
    let reason = "";
    try { reason = String((await res.json())?.error || "").slice(0, 120); } catch {}
    last = new Error(`portal job fetch ${res.status}${reason ? `: ${reason}` : ""}`);
    if (res.status < 500) break;
  }
  throw last;
}

/** Report the result, trying up to 5 times with growing waits: a lost report could make the portal post again. */
export async function report(jobId, result, { fetch, env, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let last = null;
  for (let i = 0; i < 5; i++) {
    try {
      const res = await fetch(`${env.PORTAL_URL}/api/worker/jobs/${jobId}`, {
        method: "POST",
        headers: headers(env),
        body: JSON.stringify(result),
      });
      if (res.ok) return;
      last = new Error(`portal report ${res.status}`);
    } catch (err) {
      last = err;
    }
    await sleep(5000 * (i + 1));
  }
  throw last;
}
