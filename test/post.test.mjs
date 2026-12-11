import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeFetch, baseJob, noSleep } from "./helpers.mjs";
import { runJob } from "../post.mjs";

const env = { PORTAL_URL: "https://portal.test", WORKER_SECRET: "WS" };

function capture() {
  const lines = [];
  return { lines, log: (...a) => lines.push(a.join(" ")) };
}

test("fetches the job, uploads and reports success", async () => {
  const f = fakeFetch((url, init) => {
    if (url.hostname === "portal.test" && (init.method || "GET") === "GET") return { body: baseJob() };
    if (url.hostname === "portal.test" && init.method === "POST") return { body: { ok: true } };
    return { status: 500, body: {} };
  });
  const out = capture();
  const uploaders = { youtube: async () => ({ platformPostId: "yt1" }) };
  const code = await runJob("42", { fetch: f, env, log: out.log, uploaders });
  assert.equal(code, 0);
  const get = f.calls[0];
  assert.equal(get.url.pathname, "/api/worker/jobs/42");
  assert.equal(get.headers.authorization, "Bearer WS");
  assert.deepEqual(f.calls[1].body, { ok: true, platformPostId: "yt1" });
  assert.ok(out.lines.includes("job 42 ok"));
});

test("reports a reconnect failure and never prints secrets or the caption", async () => {
  const f = fakeFetch((url, init) => {
    if ((init.method || "GET") === "GET") return { body: baseJob({ platform: "instagram" }) };
    return { body: { ok: true } };
  });
  const out = capture();
  const err = Object.assign(new Error("Instagram said: token expired PRIVATE CAPTION"), { name: "UploadError", reconnect: true });
  const uploaders = { instagram: async () => { throw err; } };
  const code = await runJob("42", { fetch: f, env, log: out.log, uploaders });
  assert.equal(code, 0);
  const report = f.calls[1].body;
  assert.equal(report.ok, false);
  assert.equal(report.reconnect, true);
  assert.ok(out.lines.includes("job 42 failed"));
  const printed = out.lines.filter((l) => !l.startsWith("::add-mask::")).join("\n");
  assert.equal(printed.includes("ACCESS-SECRET"), false);
  assert.equal(printed.includes("DRIVE-SECRET"), false);
  assert.equal(printed.includes("PRIVATE CAPTION"), false);
  assert.ok(out.lines.includes("::add-mask::ACCESS-SECRET"));
  assert.ok(out.lines.includes("::add-mask::DRIVE-SECRET"));
});

test("passes needsYou through for private TikTok posts", async () => {
  const f = fakeFetch((url, init) => ((init.method || "GET") === "GET" ? { body: baseJob({ platform: "tiktok" }) } : { body: { ok: true } }));
  const uploaders = { tiktok: async () => ({ platformPostId: "pub1", needsYou: true }) };
  await runJob("42", { fetch: f, env, log: () => {}, uploaders });
  assert.deepEqual(f.calls[1].body, { ok: true, platformPostId: "pub1", needsYou: true });
});

test("exits 1 when the result cannot be reported", async () => {
  const f = fakeFetch((url, init) => ((init.method || "GET") === "GET" ? { body: baseJob() } : { status: 500, body: {} }));
  const code = await runJob("42", { fetch: f, env, log: () => {}, sleep: noSleep, uploaders: { youtube: async () => ({ platformPostId: "x" }) } });
  assert.equal(code, 1);
});

test("refuses a job id that is not a number", async () => {
  const f = fakeFetch(() => ({ body: {} }));
  const code = await runJob("../etc", { fetch: f, env, log: () => {}, uploaders: {} });
  assert.equal(code, 1);
  assert.equal(f.calls.length, 0);
});

test("tries the job fetch again after a 500 or a network error, then posts (10 Dec 2026 lost fetch)", async () => {
  let gets = 0;
  const f = fakeFetch((url, init) => {
    if ((init.method || "GET") === "GET") {
      gets++;
      if (gets === 1) throw new TypeError("fetch failed");
      if (gets === 2) return { status: 500, body: { error: "Could not build the job." } };
      return { body: baseJob() };
    }
    return { body: { ok: true } };
  });
  const out = capture();
  const code = await runJob("42", { fetch: f, env, log: out.log, uploaders: { youtube: async () => ({ platformPostId: "yt1" }) }, sleep: noSleep });
  assert.equal(code, 0);
  assert.equal(gets, 3);
  assert.ok(out.lines.includes("job 42 ok"));
});

test("a 4xx job answer is final and its reason is logged", async () => {
  let gets = 0;
  const f = fakeFetch((url, init) => { gets++; return { status: 409, body: { error: "That post is not waiting to be sent." } }; });
  const out = capture();
  const code = await runJob("42", { fetch: f, env, log: out.log, uploaders: {}, sleep: noSleep });
  assert.equal(code, 1);
  assert.equal(gets, 1);
  assert.ok(out.lines.some((l) => l === "job 42 could not be fetched (portal job fetch 409: That post is not waiting to be sent.)"), out.lines.join("|"));
});

test("gives up after 3 failed fetches and says why", async () => {
  let gets = 0;
  const f = fakeFetch(() => { gets++; return { status: 502, body: {} }; });
  const out = capture();
  const code = await runJob("42", { fetch: f, env, log: out.log, uploaders: {}, sleep: noSleep });
  assert.equal(code, 1);
  assert.equal(gets, 3);
  assert.ok(out.lines.some((l) => l.startsWith("job 42 could not be fetched (portal job fetch 502")));
});
