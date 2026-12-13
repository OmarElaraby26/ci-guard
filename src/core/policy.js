import { parse } from 'yaml';
import { matchAny } from './glob.js';

export const ACTION_REPO = 'OmarElaraby26/ci-guard';
const SHA_RE = /^[0-9a-f]{40}$/;
const PR_TYPES = ['opened', 'synchronize', 'reopened', 'ready_for_review'];

const asArray = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Trim and strip an optional `${{ }}` wrapper so `if:` forms compare equal. */
function expr(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  const m = /^\$\{\{([\s\S]*)\}\}$/.exec(t);
  return (m ? m[1] : t).trim().replace(/\s+/g, ' ');
}

function actionRef(uses, name) {
  if (typeof uses !== 'string') return null;
  const m = new RegExp(`^${ACTION_REPO}/actions/${name}@(.+)$`).exec(uses);
  return m ? m[1] : null;
}

function allUses(job) {
  const list = [];
  if (typeof job.uses === 'string') list.push(job.uses);
  for (const step of asArray(job.steps)) if (isObj(step) && typeof step.uses === 'string') list.push(step.uses);
  return list;
}

/**
 * Policy test P1 (design 7.6).
 * @param {object} p
 * @param {object} p.config validated config (defaults applied)
 * @param {{file: string, text: string}[]} p.workflows every workflow file of the consumer
 * @param {string[]} [p.localActionPaths] local composite action directories found in the repo
 * @param {string} [p.configPath] path of the config file, for rule 10
 * @returns {{rule: number|string, file: string, message: string}[]}
 */
export function checkPolicy({ config, workflows, localActionPaths = [], configPath = '.github/ci-guard.json' }) {
  const v = [];
  const add = (rule, file, message) => v.push({ rule, file, message });
  const { guard_job: guardId, summary_job: summaryId } = config.workflow;

  const parsed = [];
  for (const wf of workflows) {
    try {
      const doc = parse(wf.text);
      if (!isObj(doc)) throw new Error('not a mapping');
      parsed.push({ file: wf.file, doc });
    } catch (err) {
      add('parse', wf.file, `cannot parse workflow: ${err.message}`);
    }
  }

  const main = parsed.find((w) => w.file === config.workflow.file);
  if (!main) {
    if (!v.some((x) => x.rule === 'parse' && x.file === config.workflow.file)) {
      add('parse', config.workflow.file, 'workflow file named in config.workflow.file was not found');
    }
  } else {
    const { doc, file } = main;
    const jobs = isObj(doc.jobs) ? doc.jobs : {};

    // Rule 1
    const prTypes = asArray(doc.on?.pull_request?.types);
    const missing = PR_TYPES.filter((t) => !prTypes.includes(t));
    if (missing.length) add(1, file, `on.pull_request.types must include ${missing.join(', ')}`);

    // Rule 2
    const group = doc.concurrency?.group;
    if (typeof group !== 'string' || !group.includes('github.head_ref || github.run_id')) {
      add(2, file, 'concurrency.group must use `github.head_ref || github.run_id`');
    }
    const cancel = expr(doc.concurrency?.['cancel-in-progress']);
    if (cancel !== "github.event_name == 'pull_request'") {
      add(2, file, "concurrency.cancel-in-progress must be `${{ github.event_name == 'pull_request' }}`");
    }

    // Rule 3
    const guard = jobs[guardId];
    if (!isObj(guard)) {
      add(3, file, `guard job "${guardId}" does not exist`);
    } else {
      const steps = asArray(guard.steps).filter(isObj);
      const gStep = steps.find((s) => actionRef(s.uses, 'guard') !== null);
      if (!gStep) add(3, file, `guard job "${guardId}" does not use ${ACTION_REPO}/actions/guard`);
      else if (!SHA_RE.test(actionRef(gStep.uses, 'guard'))) add(3, file, 'guard action must be pinned to a 40-character commit SHA');
      const checkout = steps.find((s) => typeof s.uses === 'string' && /^actions\/checkout@/.test(s.uses));
      const depth = checkout?.with?.['fetch-depth'];
      if (!checkout || !(Number(depth) >= 2 || Number(depth) === 0) || depth === undefined || depth === '') {
        add(3, file, 'guard job must check out with fetch-depth 2 or more');
      }
    }

    // Rule 4
    for (const [id, job] of Object.entries(jobs)) {
      if (id === guardId || id === summaryId || !isObj(job)) continue;
      if (!asArray(job.needs).includes(guardId)) add(4, file, `job "${id}" must need "${guardId}"`);
      const want = `contains(fromJSON(needs.${guardId}.outputs.jobs), '${id}')`;
      if (expr(job.if) !== want) add(4, file, `job "${id}" must have \`if: ${want}\``);
    }

    // Rule 5
    const summary = jobs[summaryId];
    if (!isObj(summary)) {
      add(5, file, `summary job "${summaryId}" does not exist`);
    } else {
      if (expr(summary.if) !== 'always()') add(5, file, 'summary job must have `if: always()`');
      const needs = asArray(summary.needs);
      const absent = Object.keys(jobs).filter((id) => id !== summaryId && !needs.includes(id));
      if (absent.length) add(5, file, `summary job must need every other job; missing ${absent.join(', ')}`);
      const sStep = asArray(summary.steps).filter(isObj).find((s) => actionRef(s.uses, 'summary') !== null);
      if (!sStep) add(5, file, `summary job does not use ${ACTION_REPO}/actions/summary`);
      else {
        if (!SHA_RE.test(actionRef(sStep.uses, 'summary'))) add(5, file, 'summary action must be pinned to a 40-character commit SHA');
        if (expr(sStep.with?.needs) !== 'toJSON(needs)') add(5, file, 'summary step must pass `needs: ${{ toJSON(needs) }}`');
        if (expr(sStep.with?.required) !== `needs.${guardId}.outputs.required`) {
          add(5, file, `summary step must pass \`required: \${{ needs.${guardId}.outputs.required }}\``);
        }
      }
    }

    // Rule 7
    const actual = new Set(Object.keys(jobs).filter((id) => id !== guardId && id !== summaryId));
    const wanted = new Set(config.jobs);
    const extra = [...actual].filter((j) => !wanted.has(j));
    const absent = [...wanted].filter((j) => !actual.has(j));
    if (extra.length || absent.length) {
      add(7, file, `workflow jobs differ from config jobs (not in config: ${extra.join(', ') || 'none'}; not in workflow: ${absent.join(', ') || 'none'})`);
    }
  }

  const covered = (path) => matchAny(config.protected_files, path) || matchAny(config.protected_files, `${path}/action.yml`);

  for (const { doc, file } of parsed) {
    for (const [id, job] of Object.entries(isObj(doc.jobs) ? doc.jobs : {})) {
      if (!isObj(job)) continue;
      // Rule 6 (jobs that call a reusable workflow cannot set a timeout)
      if (typeof job.uses !== 'string') {
        const t = job['timeout-minutes'];
        if (typeof t !== 'number' || !(t > 0) || t > config.max_timeout_minutes) {
          add(6, file, `job "${id}" must set timeout-minutes at or below ${config.max_timeout_minutes}`);
        }
      }
      for (const uses of allUses(job)) {
        if (uses.startsWith('./')) {
          // Rule 8
          const path = uses.slice(2).replace(/\/$/, '');
          if (!covered(path)) add(8, file, `local action ${uses} is not covered by protected_files`);
        } else if (config.require_sha_pins) {
          // Rule 9
          const ok = uses.startsWith('docker://') ? /@sha256:[0-9a-f]{64}$/.test(uses) : SHA_RE.test(uses.split('@')[1] ?? '');
          if (!ok) add(9, file, `"${uses}" must be pinned to a full commit SHA or image digest`);
        }
      }
    }
  }

  // Rule 10
  if (!matchAny(config.protected_files, configPath)) add(10, configPath, 'protected_files must cover the config file');
  for (const wf of workflows) {
    if (!matchAny(config.protected_files, wf.file)) add(10, wf.file, 'protected_files must cover every workflow file');
  }
  for (const dir of localActionPaths) {
    if (!covered(dir)) add(10, dir, 'protected_files must cover every local action path');
  }
  return v;
}
