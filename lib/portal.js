// Talks to the portal: fetch one job, report its result.

function headers(env) {
  return { authorization: `Bearer ${env.WORKER_SECRET}`, "content-type": "application/json" };
}

export async function getJob(jobId, { fetch, env }) {
  const res = await fetch(`${env.PORTAL_URL}/api/worker/jobs/${jobId}`, { headers: headers(env) });
  if (!res.ok) throw new Error(`portal job fetch ${res.status}`);
  return res.json();
}

export async function report(jobId, result, { fetch, env }) {
  const res = await fetch(`${env.PORTAL_URL}/api/worker/jobs/${jobId}`, {
    method: "POST",
    headers: headers(env),
    body: JSON.stringify(result),
  });
  if (!res.ok) throw new Error(`portal report ${res.status}`);
}
