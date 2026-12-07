// Run: npm test (from workers/dispatch-cron)
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { buildDispatchRequest, dispatch } from "../src/index.js";

const env = {
  GITHUB_TOKEN: "t0ken",
  GITHUB_REPO: "meitzuen/observe.market",
  GITHUB_WORKFLOW: "update_data.yml",
  GITHUB_REF: "main",
};

test("builds the workflow_dispatch request", async () => {
  const req = buildDispatchRequest(env);
  assert.equal(req.method, "POST");
  assert.equal(
    req.url,
    "https://api.github.com/repos/meitzuen/observe.market/actions/workflows/update_data.yml/dispatches",
  );
  assert.equal(req.headers.get("Authorization"), "Bearer t0ken");
  assert.ok(req.headers.get("User-Agent"));
  assert.deepEqual(await req.json(), { ref: "main", inputs: { skip_if_done: "true" } });
});

test("refuses to run without a token or with a bad repo", () => {
  assert.throws(() => buildDispatchRequest({ ...env, GITHUB_TOKEN: "" }), /GITHUB_TOKEN/);
  assert.throws(() => buildDispatchRequest({ ...env, GITHUB_REPO: "x/y/z" }), /GITHUB_REPO/);
});

test("throws on a non-2xx answer so the cron shows as failed", async () => {
  const fake = async () => new Response('{"message":"Bad credentials"}', { status: 401 });
  await assert.rejects(dispatch(env, fake), /401 .*Bad credentials/);
});

test("scheduled() dispatches once", async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (req) => {
    calls.push(req.url);
    return new Response(null, { status: 204 });
  };
  try {
    await worker.scheduled({ cron: "30 7 * * 1-5" }, env, {});
  } finally {
    globalThis.fetch = orig;
  }
  assert.equal(calls.length, 1);
});
