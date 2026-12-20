/**
 * Hook entrypoints: bash-gate, skill-gate, edit-gate, approval-recorder.
 * Each takes the parsed payload and a `deps` object (real in main.js, stubs
 * in tests) and returns the JSON the hook prints, or null to allow.
 */
import { parseGuarded } from './guarded-parse.js';
import { analyze } from './rules.js';
import { claim, writeRecord, ACTIONS } from './approvals.js';
import { spawnerPair } from './procbind.js';

export const APPROVE_NAME = 'ci-guard:approve';

const preDeny = (reason) => ({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
});

export function typeHint(need) {
  return `/ci-guard:approve ${need.action} ${need.repo} ${need.action === 'rerun' ? need.runId : need.pr}`;
}

// GitHub names: an owner is 1 to 39 letters, digits or single hyphens and does not
// start or end with a hyphen. A repository is 1 to 100 letters, digits, `.`, `_` or `-`,
// and is not `.` or `..`.
const OWNER_RE = /^(?!-)(?!.*--)(?!.*-$)[A-Za-z0-9-]{1,39}$/;
const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

export function parseRepo(text) {
  const m = /^([^/]+)\/([^/]+)$/.exec(text);
  if (!m || !OWNER_RE.test(m[1]) || !NAME_RE.test(m[2]) || m[2] === '.' || m[2] === '..') return null;
  return `${m[1]}/${m[2]}`;
}

// ------------------------------------------------------------- bash-gate

export const UNREADABLE_CODE = 'E-unreadable';
export const UNREADABLE_REASON =
  `ci-guard ${UNREADABLE_CODE}: the gate cannot read this shell command (a syntax error that bash would reject, such as an unclosed quote, \`$(\`, \`\${\` or backtick, a shape the gate does not model, or nesting deeper than 6), so it cannot tell whether it runs a guarded command. Denied, not allowed. Split it into simpler commands, or write the script to a file and run the file.`;

export const TOOLONG_CODE = 'E-toolong';
export const TOOLONG_REASON =
  `ci-guard ${TOOLONG_CODE}: this shell command is too long or holds too many \`$(\` substitutions for the gate to read in time, so it cannot tell whether it runs a guarded command. Denied, not allowed. Shorten it, or write the script to a file and run the file.`;

export const WORKER_CODE = 'E-worker';
export const WORKER_REASON =
  `ci-guard ${WORKER_CODE}: the gate could not run its parse worker for this long shell command (the worker did not start, crashed or sent no result), so it cannot tell whether the command runs a guarded command. Denied, not allowed. Try again, shorten the command, or write the script to a file and run the file.`;

export async function bashGate(payload, deps) {
  const command = payload?.tool_input?.command;
  if (typeof command !== 'string') return null;
  const dataDir = deps.dataDir;
  if (dataDir && command.includes(dataDir)) {
    return preDeny('ci-guard: Bash access to the plugin data folder is denied. Approvals come only from the typed command.');
  }
  const parsed = parseGuarded(command, deps.parseOptions);
  // Fail closed (#27): a command the parser cannot read may hold a gated command, so no other
  // rule can vouch for it. This check comes before every other rule.
  if (parsed.unreadable) return preDeny(parsed.fail === 'too-long' || parsed.fail === 'timeout' ? TOOLONG_REASON : parsed.fail === 'worker' ? WORKER_REASON : UNREADABLE_REASON);
  const ctx = deps.context(payload);
  const { denies, needs } = await analyze(parsed.commands, ctx);
  if (denies.length) return preDeny(denies.map((d) => d.reason).join(' '));
  if (!needs.length) return null;

  if (!dataDir) return preDeny('ci-guard: CLAUDE_PLUGIN_DATA is not set, so no approval can be checked. Failing closed.');
  const pair = deps.pair();
  if (!pair.ok) return preDeny(`ci-guard: cannot read this session's process identity (${pair.error}). Failing closed, so no approval counts.`);
  for (const need of needs) {
    try {
      need.live = need.action === 'rerun' ? (await deps.api(`repos/${need.repo}/actions/runs/${need.runId}`))?.head_sha : (await deps.api(`repos/${need.repo}/pulls/${need.pr}`))?.head?.sha;
    } catch (e) {
      return preDeny(`ci-guard: cannot read the live head of ${need.repo} (${e.message}). Failing closed.`);
    }
    if (!need.live) return preDeny(`ci-guard: cannot read the live head of ${need.repo}. Failing closed.`);
  }
  const res = claim(dataDir, needs, { sessionId: payload.session_id, pair, now: deps.now?.() });
  if (res.ok) return null;
  const m = res.missing;
  return preDeny(
    `ci-guard: ${{ ready: 'marking a PR ready for review', update: 'updating the branch of a ready PR (it starts a full run)', rerun: 're-running a workflow run' }[m.action]} needs your approval for this exact target (${m.repo} ${m.action === 'rerun' ? `run ${m.runId}` : `PR #${m.pr}`}, head ${String(m.live).slice(0, 7)}). Ask the person to type: ${typeHint(m)}`,
  );
}

// ------------------------------------------------------------- skill-gate

export function normalizeSkill(name) {
  return String(name ?? '').trim().replace(/^\/+/, '').toLowerCase();
}

export function skillGate(payload) {
  const n = normalizeSkill(payload?.tool_input?.skill);
  if (n === APPROVE_NAME || n === 'approve') {
    return preDeny('ci-guard: /ci-guard:approve runs only when a person types it. The model cannot call it.');
  }
  return null;
}

// ------------------------------------------------------------- edit-gate

export function editGate(payload, deps) {
  const p = payload?.tool_input?.file_path ?? payload?.tool_input?.notebook_path;
  if (typeof p !== 'string') return null;
  for (const dir of [deps.dataDir, deps.pluginRoot]) {
    if (dir && (p === dir || p.startsWith(`${dir.replace(/\/$/, '')}/`))) {
      return preDeny('ci-guard: the plugin folder and its data folder are protected from edits.');
    }
  }
  return null;
}

// ------------------------------------------------------------- recorder

const block = (reason) => ({ decision: 'block', reason });

export async function approvalRecorder(payload, deps) {
  if (payload?.expansion_type !== 'slash_command' || payload?.command_name !== APPROVE_NAME || payload?.command_source !== 'plugin') {
    return null; // not ours: let it through untouched
  }
  const usage =
    'Type `/ci-guard:approve ready [<owner>/<repo>] <PR number>`, `/ci-guard:approve update [<owner>/<repo>] <PR number>` or `/ci-guard:approve rerun [<owner>/<repo>] <run id>`.';
  const parts = String(payload.command_args ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length !== 2 && parts.length !== 3) return block(`ci-guard recorded nothing: expected an action, an optional <owner>/<repo> and a number. ${usage}`);
  const action = parts[0];
  let target = parts[parts.length - 1];
  let repoArg = parts.length === 3 ? parts[1] : null;
  if (!ACTIONS.has(action)) return block(`ci-guard recorded nothing: unknown action "${action}". ${usage}`);
  const short = parts.length === 2 && action !== 'rerun' ? /^([^#\s]+)#(.+)$/.exec(target) : null; // <owner>/<repo>#<number>
  if (short) [, repoArg, target] = short;
  let repo = null;
  if (repoArg !== null) {
    repo = parseRepo(repoArg);
    if (!repo) return block(`ci-guard recorded nothing: "${repoArg}" is not a valid GitHub <owner>/<repo>. ${usage}`);
  }
  // PR numbers are small. Workflow run ids are 11 digits today, so a run id may use up to 19.
  if (!(action === 'rerun' ? /^[1-9]\d{0,18}$/ : /^[1-9]\d{0,9}$/).test(target)) return block(`ci-guard recorded nothing: "${target}" is not a number. ${usage}`);
  if (!deps.dataDir) return block('ci-guard recorded nothing: CLAUDE_PLUGIN_DATA is not set.');
  const pair = deps.pair();
  if (!pair.ok) return block(`ci-guard recorded nothing: cannot read this session's process identity (${pair.error}).`);
  if (!repo) repo = deps.repoFromCwd(payload.cwd);
  if (!repo) return block(`ci-guard recorded nothing: cannot tell the GitHub repository of the current folder. Add it: /ci-guard:approve ${action} <owner>/<repo> ${target}`);

  let head;
  let what;
  try {
    if (action === 'ready' || action === 'update') {
      const pr = await deps.api(`repos/${repo}/pulls/${target}`);
      if (!pr || pr.state !== 'open') return block(`ci-guard recorded nothing: ${repo} PR #${target} is not open.`);
      if (action === 'ready' && !pr.draft) return block(`ci-guard recorded nothing: ${repo} PR #${target} is already ready for review.`);
      if (action === 'update' && pr.draft) return block(`ci-guard recorded nothing: ${repo} PR #${target} is a draft, and a branch update needs no approval.`);
      head = pr.head?.sha;
      what = action === 'ready' ? `mark ${repo} PR #${target} ready for review` : `update the branch of ${repo} PR #${target} (starts a full run)`;
    } else {
      const run = await deps.api(`repos/${repo}/actions/runs/${target}`);
      head = run?.head_sha;
      what = `re-run ${repo} run ${target}`;
    }
  } catch (e) {
    return block(`ci-guard recorded nothing: GitHub could not be read (${e.message}).`);
  }
  if (!/^[0-9a-f]{40}$/.test(head ?? '')) return block('ci-guard recorded nothing: GitHub returned no head commit for that target.');

  const rec = writeRecord(
    deps.dataDir,
    {
      action,
      repo,
      target,
      ...(action === 'rerun' ? { run_id: target } : { pr: target }),
      head_sha: head,
      session_id: payload.session_id,
      cc_pid: pair.pid,
      cc_start: pair.start,
      prompt_id: payload.prompt_id,
      prompt: payload.prompt,
    },
    { now: deps.now?.() },
  );
  return block(`ci-guard approved once: ${what} at head ${head}. Valid until ${rec.expires_at}, for this session only. The model was not shown this command.`);
}

export { spawnerPair };
