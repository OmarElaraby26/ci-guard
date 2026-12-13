import { DEFAULTS } from './config.js';

const PER_PAGE = 100;
const CACHE_KEY_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+:\d+:\d+$/;

/** First day of the UTC calendar month containing `date`, as YYYY-MM-DD. */
export function periodStart(date) {
  return `${date.toISOString().slice(0, 7)}-01`;
}

/** Month id, YYYY-MM, used in CI cache keys. */
export function periodId(date) {
  return date.toISOString().slice(0, 7);
}

/**
 * Runner class from job labels (design 7.4). Returns null for an unknown class.
 *
 * The jobs API documents `labels` for every job ("List jobs for a workflow run",
 * https://docs.github.com/en/rest/actions/workflow-jobs). It documents no field that marks
 * a runner as GitHub-hosted: `runner_group_name` and `runner_name` carry only a type.
 * So a job counts as GitHub-hosted only when a label is a standard GitHub-hosted label
 * (ubuntu-*, windows-*, macos-*; https://docs.github.com/en/actions/reference/runners/github-hosted-runners).
 * GitHub does not bill self-hosted runners
 * (https://docs.github.com/en/billing/managing-billing-for-your-products/managing-billing-for-github-actions/about-billing-for-github-actions),
 * and a third-party runner has its own label, which is unknown here.
 */
export function runnerClass(labels) {
  const lower = (labels ?? []).map((l) => String(l).toLowerCase());
  if (lower.includes('self-hosted')) return 'self-hosted';
  if (lower.some((l) => l.startsWith('ubuntu-'))) return 'linux';
  if (lower.some((l) => l.startsWith('windows-'))) return 'windows';
  if (lower.some((l) => l.startsWith('macos-'))) return 'macos';
  return null;
}

/** Whole minutes of one job, rounded up. Null when the job has not completed. */
export function jobMinutes(job) {
  if (!job.started_at || !job.completed_at) return null;
  const ms = Date.parse(job.completed_at) - Date.parse(job.started_at);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.ceil(ms / 60000);
}

/** Keep only well-formed cache entries. Anything else is dropped, never trusted. */
export function sanitizeEntries(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (CACHE_KEY_RE.test(key) && typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      out[key] = value;
    }
  }
  return out;
}

class Stop extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

/**
 * Read estimated Actions usage for the UTC month (design 7.4).
 *
 * @param {object} p
 * @param {{get: Function}} p.http GitHub HTTP port
 * @param {string[]} p.repos `owner/repo` list
 * @param {object} p.budget config budget (prices)
 * @param {Date} p.now
 * @param {number} p.deadlineSeconds one shared limit for the whole read
 * @param {Record<string, number>} [p.entries] cached cost per completed run attempt
 * @param {() => number} [p.clock] ms clock, injected in tests
 * @returns {Promise<{state: 'ok'|'unknown', usd: number|null, reason?: string,
 *   byRepo: Record<string, number>, unknownLabels: string[], entries: Record<string, number>,
 *   requests: number}>}
 */
export async function readUsage({ http, repos, budget, now, deadlineSeconds, entries = {}, clock = Date.now }) {
  const prices = { ...DEFAULTS.prices_usd_per_minute, ...budget?.prices_usd_per_minute };
  const startedAt = clock();
  const deadlineAt = startedAt + deadlineSeconds * 1000;
  const known = sanitizeEntries(entries);
  const out = { ...known };
  const byRepo = {};
  const unknownLabels = new Set();
  let requests = 0;

  async function get(path) {
    const remaining = deadlineAt - clock();
    if (remaining <= 0) throw new Stop('deadline');
    requests += 1;
    let res;
    try {
      res = await http.get(path, { signal: AbortSignal.timeout(Math.ceil(remaining)) });
    } catch (err) {
      if (clock() >= deadlineAt) throw new Stop('deadline');
      throw new Stop(`request failed: ${err?.message ?? err}`);
    }
    if (res.status < 200 || res.status >= 300) throw new Stop(`http ${res.status}`);
    return res.json;
  }

  async function pages(path, listKey) {
    const all = [];
    let lastTotal;
    for (let page = 1; ; page += 1) {
      const body = await get(`${path}${path.includes('?') ? '&' : '?'}per_page=${PER_PAGE}&page=${page}`);
      const items = body?.[listKey];
      if (!Array.isArray(items)) throw new Stop(`unexpected response shape for ${path}`);
      lastTotal = body.total_count;
      all.push(...items);
      if (items.length < PER_PAGE) break;
    }
    // The API returns at most 1,000 results for a filtered list. A shorter read
    // than total_count means the figure would under-report, so it is unknown.
    const total = lastTotal;
    if (typeof total === 'number' && total > all.length) {
      throw new Stop(`incomplete list for ${path}: total_count ${total}, read ${all.length}`);
    }
    return all;
  }

  function jobCost(job) {
    const minutes = jobMinutes(job);
    if (minutes === null) return null;
    const cls = runnerClass(job.labels);
    if (cls === null) {
      // Not provably GitHub-hosted: excluded from the estimate and reported.
      if (minutes > 0) for (const l of job.labels ?? []) unknownLabels.add(String(l));
      return 0;
    }
    return minutes * prices[cls];
  }

  try {
    const since = encodeURIComponent(`>=${periodStart(now)}`);
    for (const repo of repos) {
      const runs = await pages(`/repos/${repo}/actions/runs?created=${since}`, 'workflow_runs');
      let repoUsd = 0;
      for (const run of runs) {
        const attempts = Math.max(1, Number(run.run_attempt) || 1);
        const keys = Array.from({ length: attempts }, (_, i) => `${repo}:${run.id}:${i + 1}`);
        const completed = run.status === 'completed';
        if (completed && keys.every((k) => k in out)) {
          repoUsd += keys.reduce((s, k) => s + out[k], 0);
          continue;
        }
        const jobs = await pages(`/repos/${repo}/actions/runs/${run.id}/jobs?filter=all`, 'jobs');
        const perAttempt = new Map();
        for (const job of jobs) {
          const cost = jobCost(job);
          if (cost === null) continue; // in-flight jobs do not count
          const a = Number(job.run_attempt) || 1;
          perAttempt.set(a, (perAttempt.get(a) ?? 0) + cost);
        }
        for (const cost of perAttempt.values()) repoUsd += cost;
        if (completed) {
          for (let a = 1; a <= attempts; a += 1) out[`${repo}:${run.id}:${a}`] = perAttempt.get(a) ?? 0;
        }
      }
      byRepo[repo] = repoUsd;
    }
  } catch (err) {
    if (!(err instanceof Stop)) throw err;
    // Cached progress stays; the reading is unknown, never a lockout.
    return { state: 'unknown', usd: null, reason: err.reason, byRepo, unknownLabels: [...unknownLabels], entries: out, requests };
  }
  const usd = Object.values(byRepo).reduce((s, v) => s + v, 0);
  return { state: 'ok', usd, byRepo, unknownLabels: [...unknownLabels], entries: out, requests };
}

/**
 * Budget state (design 7.4 step 4).
 * @param {number|null} usd
 * @param {{amount_usd:number, warn_pct:number, block_pct:number, ci_reserve_usd?:number}} budget
 * @param {{ci: boolean}} opts CI compares with amount minus reserve; the plugin with the full amount
 */
export function budgetState(usd, budget, { ci }) {
  if (usd === null || usd === undefined) return { state: 'unknown', pct: null };
  const base = budget.amount_usd - (ci ? (budget.ci_reserve_usd ?? 0) : 0);
  const pct = (usd / base) * 100;
  if (pct >= budget.block_pct) return { state: 'block', pct };
  if (pct >= budget.warn_pct) return { state: 'warn', pct };
  return { state: 'ok', pct };
}
