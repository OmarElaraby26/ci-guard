import { validateConfig, withDefaults } from '../../core/config.js';
import { applyBudget, decideJobs, needsBudgetRead } from '../../core/events.js';
import { decideReuse } from '../../core/reuse.js';
import { checkPolicy } from '../../core/policy.js';
import { budgetState, readUsage } from '../../core/usage.js';

const posix = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
const join = (root, rel) => (posix(root) === '.' || posix(root) === '' ? rel : `${posix(root)}/${rel}`);

/**
 * The guard action's logic, with every side effect injected.
 * @param {object} d
 * @param {{event: string, repository: string, draft: boolean, prNumber?: number, headSha?: string, now: Date, sha?: string, ref?: string, defaultBranch?: string}} d.ctx
 * @param {{config: string, root: string, usageRead?: string}} d.inputs
 * @param {{readText(p: string): string, listDir(p: string): string[], exists(p: string): boolean}} d.fs
 * @param {{diffNames(): string[]}} d.git
 * @param {{get: Function}} d.http
 * @param {{restore(): Promise<{entries: object|null, hit: boolean}>, save(entries: object): Promise<void>}|null} d.cache
 * @param {() => number} [d.clock]
 */
export async function runGuard({ ctx, inputs, fs, git, http, cache, clock }) {
  const notes = [];
  const note = (level, message) => notes.push({ level, message });
  const result = (extra) => ({ notes, failed: null, outputs: {}, summary: '', ...extra });
  const fail = (message) => {
    note('error', message);
    return result({ failed: message });
  };

  // 1. Config
  const configPath = posix(inputs.config);
  let raw;
  try {
    raw = JSON.parse(fs.readText(join(inputs.root, configPath)));
  } catch (err) {
    return fail(`cannot read config ${configPath}: ${err.message}`);
  }
  const valid = validateConfig(raw, { configPath });
  if (!valid.ok) {
    for (const e of valid.errors) note('error', `config: ${e}`);
    return result({ failed: 'config file is invalid' });
  }
  const config = withDefaults(raw);

  // 1b. Current draft state. The event payload is frozen when the event fires, so a run
  // created for an earlier push can still say draft: true after the PR is ready.
  // https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request
  let draft = ctx.draft;
  let summary = '';
  if (ctx.event === 'pull_request' && ctx.prNumber) {
    let pr = null;
    try {
      const res = await http.get(`/repos/${ctx.repository}/pulls/${ctx.prNumber}`);
      if (res.status === 200 && res.json && typeof res.json.draft === 'boolean') pr = res.json;
      else note('warning', `cannot read pull request ${ctx.prNumber} (HTTP ${res.status}); using the event payload draft state`);
    } catch (err) {
      note('warning', `cannot read pull request ${ctx.prNumber} (${err.message}); using the event payload draft state`);
    }
    if (pr) {
      draft = pr.draft;
      const head = pr.head?.sha ?? '';
      const stale = Boolean(head && ctx.headSha && head !== ctx.headSha);
      summary = [
        '### ci-guard: pull request state',
        `- Draft state: ${draft ? 'draft' : 'ready'} (event payload: ${ctx.draft ? 'draft' : 'ready'})`,
        `- Run head: ${ctx.headSha || 'unknown'}`,
        `- Current head: ${head || 'unknown'}`,
        ...(stale ? ['- This run is for an older head. A newer push exists, and its run decides the result.'] : []),
        '',
      ].join('\n');
    }
  }

  // 2. Changed files
  let files = [];
  if (ctx.event === 'pull_request') {
    try {
      files = git.diffNames();
    } catch (err) {
      note('warning', `cannot list changed files (${err.message}); the full job set will run. Check out with fetch-depth 2.`);
    }
  }

  // 3. Event rule
  const base = decideJobs({ config, event: ctx.event, draft, files });

  // 4. Budget pre-check
  let usd = null;
  let state = 'unknown';
  let cacheStatus = 'disabled';
  if (inputs.usageRead === 'always' || needsBudgetRead({ event: ctx.event, draft })) {
    let entries = {};
    if (cache) {
      try {
        const restored = await cache.restore();
        entries = restored.entries ?? {};
        cacheStatus = restored.hit ? 'hit' : 'miss';
      } catch (err) {
        note('warning', `usage cache restore failed: ${err.message}`);
        cacheStatus = 'error';
      }
    }
    const usage = await readUsage({
      http,
      repos: [ctx.repository],
      budget: config.budget,
      now: ctx.now,
      deadlineSeconds: config.budget.ci_deadline_seconds,
      entries,
      clock,
    });
    const grew = Object.keys(usage.entries).length > Object.keys(entries).length;
    if (cache && cacheStatus !== 'error' && (cacheStatus === 'miss' || grew)) {
      try {
        await cache.save(usage.entries);
      } catch (err) {
        note('warning', `usage cache save failed: ${err.message}`);
      }
    }
    if (usage.unknownLabels.length) note('warning', `jobs on runners not identified as GitHub-hosted are excluded from the estimate; runner labels: ${usage.unknownLabels.join(', ')}`);
    if (usage.state === 'unknown') {
      note('warning', `Actions usage is unknown (${usage.reason}); every job runs`);
    } else {
      usd = usage.usd;
      const b = budgetState(usd, config.budget, { ci: true });
      state = b.state;
      const pct = Math.round(b.pct);
      if (state === 'warn') note('warning', `CI budget at ${pct} percent (estimated $${usd.toFixed(2)})`);
      if (state === 'block') note('warning', `CI budget at ${pct} percent (estimated $${usd.toFixed(2)})`);
    }
  }
  let decision = applyBudget({ config, event: ctx.event, decision: base, state });

  // 4b. Reuse a green full run of the same tree on the default branch (opt-in)
  if (config.reuse_pr_run === true && ctx.event === 'push' && ctx.defaultBranch && ctx.ref === `refs/heads/${ctx.defaultBranch}`) {
    let workflowText = '';
    try {
      workflowText = fs.readText(join(inputs.root, config.workflow.file));
    } catch {
      // unreadable workflow: decideReuse fails safe
    }
    const r = await decideReuse({ http, repository: ctx.repository, sha: ctx.sha, config, workflowText });
    if (r.skip) {
      const drop = new Set(r.jobs);
      decision = { ...decision, jobs: decision.jobs.filter((j) => !drop.has(j)), required: decision.required.filter((j) => !drop.has(j)) };
    }
    summary += [
      `### ci-guard: heavy tier ${r.skip ? 'skipped' : 'runs'}`,
      `- Decision: ${r.reason}`,
      `- Pull request: ${r.pr ?? 'none'}`,
      `- Run ID: ${r.runId ?? 'none'}`,
      `- Tree hash of ${ctx.sha}: ${r.tree ?? 'unknown'}`,
      `- Tree hash of the pull request head: ${r.prTree ?? 'unknown'}`,
      '',
    ].join('\n');
  }
  if (decision.budgetSkipped.length) {
    note('warning', `heavy tier skipped: CI budget at or above ${config.budget.block_pct} percent; skipped ${decision.budgetSkipped.join(', ')}`);
  }

  // 5. Policy test P1
  const wfDir = join(inputs.root, '.github/workflows');
  const workflows = fs
    .listDir(wfDir)
    .filter((n) => /\.ya?ml$/.test(n))
    .sort()
    .map((n) => ({ file: `.github/workflows/${n}`, text: fs.readText(`${wfDir}/${n}`) }));
  const actionsDir = join(inputs.root, '.github/actions');
  const localActionPaths = fs
    .listDir(actionsDir)
    .filter((n) => fs.exists(`${actionsDir}/${n}/action.yml`) || fs.exists(`${actionsDir}/${n}/action.yaml`))
    .map((n) => `.github/actions/${n}`);
  const violations = checkPolicy({ config, workflows, localActionPaths, configPath });
  for (const v of violations) note('error', `P1 rule ${v.rule} (${v.file}): ${v.message}`);

  return result({
    summary,
    failed: violations.length ? `${violations.length} policy violation(s)` : null,
    outputs: {
      jobs: JSON.stringify(decision.jobs),
      required: JSON.stringify(decision.required),
      classes: JSON.stringify(decision.classes),
      budget_state: state,
      budget_skipped: JSON.stringify(decision.budgetSkipped),
      usage_usd: usd === null ? '' : usd.toFixed(4),
      usage_cache: cacheStatus,
    },
  });
}
