/**
 * Entrypoint: `node index.cjs <mode>` with the hook payload on stdin.
 * Modes: bash-gate, skill-gate, edit-gate, approval-recorder.
 * Fail closed: any error on a gated call denies it. A hook that exits with a
 * code other than 0 or 2 would be a non-blocking error in Claude Code, so
 * every path here ends in exit 0 with a decision, or exit 2.
 */
import './parse-worker.js'; // first: in a parse worker it runs the parse and ends the thread
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { bashGate, skillGate, editGate, approvalRecorder } from './hooks.js';
import { spawnerPair } from './procbind.js';

const GH_TIMEOUT_MS = 15000;

function gh(args, cwd) {
  return execFileSync('gh', args, { encoding: 'utf8', timeout: GH_TIMEOUT_MS, cwd, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
}

export function repoFromRemoteUrl(url) {
  const m = /github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(String(url).trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

export function realDeps(env = process.env) {
  const repoFromCwd = (dir) => {
    try {
      return repoFromRemoteUrl(execFileSync('git', ['-C', dir, 'remote', 'get-url', 'origin'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }));
    } catch {
      return null;
    }
  };
  const api = async (path) => JSON.parse(gh(['api', path]));
  return {
    dataDir: env.CLAUDE_PLUGIN_DATA || null,
    pluginRoot: env.CLAUDE_PLUGIN_ROOT || null,
    pair: () => spawnerPair({ env }),
    repoFromCwd,
    api,
    context: (payload) => ({
      cwd: payload.cwd || process.cwd(),
      env,
      repoFromCwd,
      api,
      readFile: async (p, cwd) => {
        try {
          return readFileSync(resolve(cwd, p), 'utf8');
        } catch {
          return null;
        }
      },
      prNumber: async (repo, spec, cwd) => {
        if (spec && /^\d+$/.test(spec)) return Number(spec);
        try {
          const args = ['pr', 'view', ...(spec ? [spec] : []), '-R', repo, '--json', 'number'];
          return JSON.parse(gh(args, cwd)).number ?? null;
        } catch {
          return null;
        }
      },
      nodeInfo: async (id) => {
        try {
          const q = 'query($id:ID!){node(id:$id){... on PullRequest{number repository{nameWithOwner}}}}';
          const r = JSON.parse(gh(['api', 'graphql', '-f', `query=${q}`, '-f', `id=${id}`]));
          const n = r?.data?.node;
          return n?.number ? { number: n.number, repo: n.repository.nameWithOwner } : null;
        } catch {
          return null;
        }
      },
    }),
  };
}

export async function run(mode, payload, deps) {
  switch (mode) {
    case 'bash-gate':
      return bashGate(payload, deps);
    case 'skill-gate':
      return skillGate(payload);
    case 'edit-gate':
      return editGate(payload, deps);
    case 'approval-recorder':
      return approvalRecorder(payload, deps);
    default:
      throw new Error(`unknown mode ${mode}`);
  }
}

function failClosed(mode, payload, e) {
  const msg = `ci-guard hook error in ${mode}: ${e.message}`;
  if (mode === 'approval-recorder') return { decision: 'block', reason: `ci-guard recorded nothing. ${msg}` };
  if (mode !== 'bash-gate') return null;
  // bash-gate: deny when the command mentions a guarded tool, else allow
  const cmd = String(payload?.tool_input?.command ?? '');
  if (payload === null || /gh|curl|wget|claude|tmux|screen|kitty|wezterm|xdotool|eval|\$/.test(cmd)) {
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: msg } };
  }
  return null;
}

async function main() {
  const mode = process.argv[2];
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  let payload = null;
  try {
    payload = JSON.parse(raw);
    const out = await run(mode, payload, realDeps());
    if (out) process.stdout.write(`${JSON.stringify(out)}\n`);
    process.exit(0);
  } catch (e) {
    const out = failClosed(mode, payload, e);
    if (out) process.stdout.write(`${JSON.stringify(out)}\n`);
    process.exit(0);
  }
}

if (process.argv[1] && /(index\.cjs|plugin\/main\.js)$/.test(process.argv[1])) main();
