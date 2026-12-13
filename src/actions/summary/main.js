import * as core from '@actions/core';
import { evaluateSummary } from '../../core/events.js';

function parseJson(name, text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`input "${name}" is not valid JSON`);
  }
}

function main() {
  const needs = parseJson('needs', core.getInput('needs', { required: true }));
  const required = parseJson('required', core.getInput('required') || '[]');
  const guardJob = core.getInput('guard-job') || 'guard';
  if (typeof needs !== 'object' || needs === null || Array.isArray(needs)) throw new Error('input "needs" must be a JSON object');
  if (!Array.isArray(required)) throw new Error('input "required" must be a JSON array');

  const skipped = parseJson('budget-skipped', core.getInput('budget-skipped') || '[]');
  if (Array.isArray(skipped) && skipped.length) {
    core.warning(`heavy tier skipped by the CI budget pre-check: ${skipped.join(', ')}`);
  }
  const { ok, failures } = evaluateSummary({ needs, required, guardJob });
  for (const f of failures) core.error(f);
  if (!ok) core.setFailed(`${failures.length} check(s) failed`);
  else core.info('all required jobs succeeded');
}

try {
  main();
} catch (err) {
  core.setFailed(err instanceof Error ? err.message : String(err));
}
