import { parse } from 'yaml';

/**
 * Reuse of a pull request's full run on the default branch (#19).
 * Every doubt returns `{skip: false}`, so the full set runs.
 * REST endpoints: commits/{sha}/pulls, commits/{sha}, actions/runs, actions/runs/{id}/jobs.
 * @returns {Promise<{skip: boolean, reason: string, pr?: number, runId?: number, tree?: string, prTree?: string}>}
 */
export async function decideReuse({ http, repository, sha, config, workflowText }) {
  const get = async (path) => {
    const res = await http.get(path);
    if (res.status !== 200 || !res.json) throw new Error(`${path} returned ${res.status}`);
    return res.json;
  };
  const no = (reason, extra = {}) => ({ skip: false, reason, ...extra });
  try {
    const defs = parse(workflowText)?.jobs ?? {};
    const repo = `/repos/${repository}`;
    const tree = (await get(`${repo}/commits/${sha}`)).commit?.tree?.sha;
    const prs = (await get(`${repo}/commits/${sha}/pulls?per_page=100`)).filter((p) => p.merged_at && p.merge_commit_sha === sha);
    if (prs.length !== 1) return no(`${prs.length} merged pull requests match this commit, need exactly 1`, { tree });
    const pr = prs[0];
    const prTree = (await get(`${repo}/commits/${pr.head.sha}`)).commit?.tree?.sha;
    const evidence = { tree, prTree, pr: pr.number };
    if (!tree || tree !== prTree) return no('tree hash differs from the pull request head', evidence);

    const runs = (await get(`${repo}/actions/runs?head_sha=${pr.head.sha}&event=pull_request&status=completed&per_page=100`)).workflow_runs ?? [];
    const run = runs
      .filter((r) => String(r.path ?? '').split('@')[0] === config.workflow.file)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.run_number - a.run_number)[0];
    if (!run) return no('no completed pull request run of the workflow on the head commit', evidence);
    evidence.runId = run.id;

    const body = await get(`${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
    const jobs = body.jobs ?? [];
    if (body.total_count > jobs.length) return no('the run has more jobs than one page', evidence);
    const draftOnly = new Set(config.draft_only ?? []);
    const full = config.default_class.jobs.filter((j) => !draftOnly.has(j));
    for (const id of full) {
      const def = defs[id];
      if (!def) return no(`job "${id}" is not in the workflow file`, evidence);
      const name = def.name ?? id;
      if (def.strategy?.matrix || typeof name !== 'string' || name.includes('${{')) return no(`job "${id}" is a matrix or expression-named job; not supported`, evidence);
      const job = jobs.find((j) => j.name === name);
      if (!job) return no(`job "${id}" (name "${name}") is not in that run, so it did not select the full set`, evidence);
      if (job.conclusion !== 'success') return no(`job "${id}" concluded ${job.conclusion}`, evidence);
    }
    const heavy = new Set(config.tiers.heavy);
    return { skip: true, jobs: full.filter((j) => heavy.has(j)), reason: 'same tree, full set succeeded on the pull request', ...evidence };
  } catch (err) {
    return no(`lookup failed: ${err.message}`);
  }
}
