import * as core from '@actions/core';
import * as actionsCache from '@actions/cache';
import { execFileSync } from 'node:child_process';
import nodefs from 'node:fs';
import { createHttp } from '../../core/github.js';
import { periodId } from '../../core/usage.js';
import { runGuard } from './run.js';

const fsPort = {
  readText: (p) => nodefs.readFileSync(p, 'utf8'),
  listDir: (p) => (nodefs.existsSync(p) ? nodefs.readdirSync(p) : []),
  exists: (p) => nodefs.existsSync(p),
};

function makeCache(now) {
  const dir = process.env.RUNNER_TEMP;
  if (!dir || !actionsCache.isFeatureAvailable()) return null;
  const file = `${dir}/ci-guard-usage.json`;
  const month = periodId(now);
  const primary = `ci-guard-usage-v2-${month}-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT ?? 1}`;
  const prefix = `ci-guard-usage-v2-${month}-`;
  return {
    async restore() {
      const matched = await actionsCache.restoreCache([file], primary, [prefix]);
      if (!matched) return { entries: null, hit: false };
      core.info(`restored usage cache entry ${matched}`);
      return { entries: JSON.parse(nodefs.readFileSync(file, 'utf8')), hit: true };
    },
    async save(entries) {
      nodefs.writeFileSync(file, JSON.stringify(entries));
      await actionsCache.saveCache([file], primary);
      core.info(`saved usage cache entry ${primary}`);
    },
  };
}

async function main() {
  const token = core.getInput('token');
  if (token) core.setSecret(token);
  const now = new Date();
  let draft = false;
  let defaultBranch = '';
  let prNumber = 0;
  let headSha = '';
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (eventPath && nodefs.existsSync(eventPath)) {
    const payload = JSON.parse(nodefs.readFileSync(eventPath, 'utf8'));
    draft = payload.pull_request?.draft === true;
    prNumber = payload.pull_request?.number ?? 0;
    headSha = payload.pull_request?.head?.sha ?? '';
    defaultBranch = payload.repository?.default_branch ?? '';
  }
  const res = await runGuard({
    ctx: { event: process.env.GITHUB_EVENT_NAME ?? '', repository: process.env.GITHUB_REPOSITORY ?? '', draft, prNumber, headSha, now, sha: process.env.GITHUB_SHA ?? '', ref: process.env.GITHUB_REF ?? '', defaultBranch },
    inputs: { config: core.getInput('config') || '.github/ci-guard.json', root: core.getInput('root') || '.', usageRead: core.getInput('usage-read') || 'auto' },
    fs: fsPort,
    git: {
      diffNames: () =>
        execFileSync('git', ['diff', '--name-only', '--no-renames', 'HEAD^1', 'HEAD'], { encoding: 'utf8' })
          .split('\n')
          .filter(Boolean),
    },
    http: createHttp({ token }),
    cache: makeCache(now),
  });
  for (const n of res.notes) (n.level === 'error' ? core.error : core.warning)(n.message);
  for (const [k, v] of Object.entries(res.outputs)) core.setOutput(k, v);
  if (res.summary) await core.summary.addRaw(res.summary, true).write();
  if (res.failed) core.setFailed(res.failed);
}

main().catch((err) => core.setFailed(err instanceof Error ? err.message : String(err)));
