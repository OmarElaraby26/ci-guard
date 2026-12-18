import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const SHA_A = 'a'.repeat(40);
export const SHA_B = 'b'.repeat(40);

/** Stubbed GitHub state: PR 42 is a draft at SHA_A, run 900 at SHA_A, job 77 is in run 900. */
export function stubApi(overrides = {}) {
  const calls = [];
  const table = {
    'repos/o/r/pulls/42': { state: 'open', draft: true, head: { sha: SHA_A } },
    'repos/o/r/pulls/43': { state: 'open', draft: false, head: { sha: SHA_A } },
    'repos/o/r/pulls/44': { state: 'closed', draft: true, head: { sha: SHA_A } },
    'repos/o/r/actions/runs/900': { head_sha: SHA_A },
    'repos/o/r/actions/jobs/77': { run_id: 900 },
    ...overrides,
  };
  const api = async (path) => {
    calls.push(path);
    if (!(path in table)) throw new Error(`stub: no such path ${path}`);
    return table[path];
  };
  api.calls = calls;
  api.table = table;
  return api;
}

export function stubCtx({ files = {}, api = stubApi(), repo = 'o/r' } = {}) {
  return {
    cwd: '/work/repo',
    env: {},
    repoFromCwd: () => repo,
    api,
    readFile: async (p) => files[p] ?? null,
    prNumber: async (_repo, spec) => (spec && /^\d+$/.test(spec) ? Number(spec) : spec === 'feature-branch' ? 42 : null),
    nodeInfo: async (id) => (id === 'PR_node_42' ? { number: 42, repo: 'o/r' } : null),
  };
}

export const tmp = () => mkdtempSync(join(tmpdir(), 'ci-guard-'));
