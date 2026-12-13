// T4 proof: the workflow GITHUB_TOKEN, with `actions: read`, lists runs and jobs
// with filter=all, run_attempt, started_at, completed_at and labels.
// Prints a JSON summary for the job log. Exits 1 when any required field is missing.
const token = process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
const runId = process.env.GITHUB_RUN_ID;
if (!token || !repo || !runId) {
  console.error('GITHUB_TOKEN, GITHUB_REPOSITORY and GITHUB_RUN_ID are required');
  process.exit(2);
}

async function get(path) {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', authorization: `Bearer ${token}`, 'user-agent': 'ci-guard-proof' },
  });
  return {
    status: res.status,
    accepted: res.headers.get('x-accepted-github-permissions'),
    remaining: res.headers.get('x-ratelimit-remaining'),
    limit: res.headers.get('x-ratelimit-limit'),
    body: await res.json().catch(() => null),
  };
}

const since = `${new Date().toISOString().slice(0, 7)}-01`;
const runs = await get(`/repos/${repo}/actions/runs?created=${encodeURIComponent(`>=${since}`)}&per_page=5`);
const jobs = await get(`/repos/${repo}/actions/runs/${runId}/jobs?filter=all&per_page=100`);
const list = jobs.body?.jobs ?? [];
const done = list.filter((j) => j.completed_at);
const first = done[0];

const checks = {
  runs_list_status_200: runs.status === 200,
  runs_have_run_attempt: (runs.body?.workflow_runs ?? []).length > 0 && runs.body.workflow_runs.every((r) => Number.isInteger(r.run_attempt)),
  jobs_list_status_200: jobs.status === 200,
  at_least_one_completed_job: done.length > 0,
  job_has_run_attempt: Boolean(first) && Number.isInteger(first.run_attempt),
  job_has_started_at: Boolean(first?.started_at),
  job_has_completed_at: Boolean(first?.completed_at),
  job_has_labels: Boolean(first) && Array.isArray(first.labels) && first.labels.length > 0,
};

console.log(JSON.stringify({
  repository_visibility_note: 'Run this script from a workflow with `permissions: actions: read`.',
  runs: { status: runs.status, accepted_permissions: runs.accepted, rate_limit: `${runs.remaining}/${runs.limit}`, count: runs.body?.workflow_runs?.length ?? 0 },
  jobs: { status: jobs.status, accepted_permissions: jobs.accepted, total_count: jobs.body?.total_count ?? null, completed: done.length },
  sample_job: first ? { name: first.name, run_attempt: first.run_attempt, started_at: first.started_at, completed_at: first.completed_at, labels: first.labels } : null,
  checks,
}, null, 2));
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
