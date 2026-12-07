// Cloudflare Worker: on a Cron Trigger, start the "Update Stock Data"
// GitHub Actions workflow through the workflow_dispatch API.
//
// The workflow itself skips when R2 already has the day's data
// (skip_if_done), so firing more than once a day is safe and is how a late
// index gets retried.
//
// Secrets / vars (see wrangler.jsonc and README.md):
//   GITHUB_TOKEN     secret, fine-grained PAT with "Actions: Read and write" on the repo
//   GITHUB_REPO      "owner/name"
//   GITHUB_WORKFLOW  workflow file name, e.g. "update_data.yml"
//   GITHUB_REF       branch to run on, e.g. "main"

export function buildDispatchRequest(env) {
  const repo = env.GITHUB_REPO;
  const workflow = env.GITHUB_WORKFLOW || "update_data.yml";
  if (!env.GITHUB_TOKEN) throw new Error("GITHUB_TOKEN secret is not set");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || "")) {
    throw new Error(`GITHUB_REPO must be "owner/name", got "${repo}"`);
  }
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
  return new Request(url, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "observe-market-dispatch-cron",
      "Content-Type": "application/json",
    },
    // workflow_dispatch inputs are always strings on the wire.
    body: JSON.stringify({
      ref: env.GITHUB_REF || "main",
      inputs: { skip_if_done: "true" },
    }),
  });
}

export async function dispatch(env, fetchImpl = fetch) {
  const res = await fetchImpl(buildDispatchRequest(env));
  if (!res.ok) {
    const text = await res.text();
    // Throwing marks the cron invocation as failed in the Worker's logs.
    throw new Error(`workflow_dispatch failed: ${res.status} ${text.slice(0, 500)}`);
  }
  return res.status;
}

export default {
  async scheduled(controller, env, ctx) {
    const status = await dispatch(env);
    console.log(`cron "${controller.cron}" dispatched ${env.GITHUB_WORKFLOW} on ${env.GITHUB_REF}: HTTP ${status}`);
  },

  // No public HTTP surface: workers_dev and routes are off in wrangler.jsonc.
  // This only answers `wrangler dev` so a local run shows something.
  async fetch() {
    return new Response("dispatch-cron: cron-only Worker\n", { status: 404 });
  },
};
