// Talks to the portal: fetch one job, report its result.

function headers(env) {
  return { authorization: `Bearer ${env.WORKER_SECRET}`, "content-type": "application/json" };
}

export async function getJob(jobId, { fetch, env }) {
  const res = await fetch(`${env.PORTAL_URL}/api/worker/jobs/${jobId}`, { headers: headers(env) });
  if (!res.ok) throw new Error(`portal job fetch ${res.status}`);
  return res.json();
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
