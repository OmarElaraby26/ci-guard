import { classify } from './classify.js';

/**
 * Event rule (design 7.4 step 3). Returns the jobs to run and the jobs that must succeed.
 * @param {object} p
 * @param {object} p.config validated config
 * @param {string} p.event `GITHUB_EVENT_NAME`
 * @param {boolean} p.draft pull request draft flag
 * @param {string[]} p.files changed paths (pull_request only)
 */
export function decideJobs({ config, event, draft, files }) {
  const draftOnly = new Set(config.draft_only ?? []);
  if (event !== 'pull_request') {
    const all = config.jobs.filter((j) => !draftOnly.has(j));
    return { classes: [], jobs: all, required: [...all] };
  }
  const { classes, jobs: needed } = classify(config, files);
  const jobs = draft ? needed.filter((j) => config.tiers.fast.includes(j)) : needed.filter((j) => !draftOnly.has(j));
  return { classes, jobs, required: [...jobs] };
}

/** Whether the budget pre-check reads usage for this event (drafts run no heavy job). */
export function needsBudgetRead({ event, draft }) {
  if (event === 'push') return true;
  return event === 'pull_request' && !draft;
}

/**
 * Apply the budget state. Only a pull_request over the block line loses its heavy jobs.
 * A push keeps every job so the default branch keeps full coverage.
 */
export function applyBudget({ config, event, decision, state }) {
  if (state !== 'block' || event !== 'pull_request') return { ...decision, budgetSkipped: [] };
  const heavy = new Set(config.tiers.heavy);
  const skipped = decision.jobs.filter((j) => heavy.has(j));
  return {
    ...decision,
    jobs: decision.jobs.filter((j) => !heavy.has(j)),
    required: decision.required.filter((j) => !heavy.has(j)),
    budgetSkipped: skipped,
  };
}

/**
 * Summary rule (design 7.5).
 * @param {{needs: Record<string,{result:string}>, required: string[], guardJob: string}} p
 * @returns {{ok: boolean, failures: string[]}}
 */
export function evaluateSummary({ needs, required, guardJob }) {
  const failures = [];
  const guard = needs[guardJob];
  if (!guard || guard.result !== 'success') {
    failures.push(`guard job "${guardJob}" result is ${guard ? guard.result : 'missing'}, not success`);
  }
  for (const [id, n] of Object.entries(needs)) {
    if (id === guardJob) continue;
    if (n.result === 'failure' || n.result === 'cancelled') failures.push(`job "${id}" ${n.result}`);
  }
  for (const id of required) {
    const n = needs[id];
    if (!n) failures.push(`required job "${id}" is missing from needs`);
    else if (n.result !== 'success') {
      if (n.result === 'skipped') failures.push(`required job "${id}" was skipped`);
      else if (n.result !== 'failure' && n.result !== 'cancelled') failures.push(`required job "${id}" result is ${n.result}`);
    }
  }
  return { ok: failures.length === 0, failures };
}
