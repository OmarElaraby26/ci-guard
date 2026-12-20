import Ajv2020 from 'ajv/dist/2020.js';
import schema from '../../schema/ci-guard.schema.json' with { type: 'json' };
import { matchAny } from './glob.js';

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateSchema = ajv.compile(schema);

export const DEFAULTS = {
  max_timeout_minutes: 60,
  require_sha_pins: true,
  ci_reserve_usd: 0,
  ci_deadline_seconds: 30,
  plugin_deadline_seconds: 60,
  prices_usd_per_minute: { linux: 0.006, windows: 0.01, macos: 0.062, 'self-hosted': 0 },
};

function formatAjv(err) {
  const where = err.instancePath || '(root)';
  if (err.keyword === 'additionalProperties') {
    return `${where}: unknown key "${err.params.additionalProperty}"`;
  }
  return `${where}: ${err.message}`;
}

/**
 * Validate a parsed config object.
 * @param {unknown} config
 * @param {{configPath?: string}} [opts] path of the config file inside the repo
 * @returns {{ok: boolean, errors: string[]}}
 */
export function validateConfig(config, opts = {}) {
  if (config && typeof config === 'object' && 'version' in config && config.version !== 1) {
    return { ok: false, errors: [`unsupported config version ${JSON.stringify(config.version)}; this release knows version 1`] };
  }
  if (!validateSchema(config)) {
    return { ok: false, errors: validateSchema.errors.map(formatAjv) };
  }

  const errors = [];
  const known = new Set(config.jobs);
  const refs = [
    ...config.classes.flatMap((c) => c.jobs.map((j) => [`class "${c.name}"`, j])),
    ...config.default_class.jobs.map((j) => ['default_class', j]),
    ...config.tiers.fast.map((j) => ['tiers.fast', j]),
    ...config.tiers.heavy.map((j) => ['tiers.heavy', j]),
    ...(config.draft_only ?? []).map((j) => ['draft_only', j]),
  ];
  for (const [where, job] of refs) {
    if (!known.has(job)) errors.push(`${where} names job "${job}" that is not in jobs`);
  }

  for (const job of config.jobs) {
    const n = Number(config.tiers.fast.includes(job)) + Number(config.tiers.heavy.includes(job));
    if (n !== 1) errors.push(`job "${job}" must be in exactly one tier, found ${n}`);
  }

  const { budget } = config;
  if (!(budget.warn_pct < budget.block_pct)) errors.push('budget.warn_pct must be lower than budget.block_pct');
  if (budget.ci_reserve_usd !== undefined && !(budget.ci_reserve_usd < budget.amount_usd)) {
    errors.push('budget.ci_reserve_usd must be lower than budget.amount_usd');
  }

  if (config.workflow.guard_job === config.workflow.summary_job) {
    errors.push('workflow.guard_job and workflow.summary_job must differ');
  }
  if (known.has(config.workflow.guard_job) || known.has(config.workflow.summary_job)) {
    errors.push('jobs must not list the guard job or the summary job');
  }

  if (opts.configPath && !matchAny(config.protected_files, opts.configPath)) {
    errors.push(`protected_files must cover the config file ${opts.configPath}`);
  }
  for (const def of config.review?.agent_definitions ?? []) {
    if (!matchAny(config.protected_files, def)) errors.push(`protected_files must cover reviewer definition ${def}`);
  }
  return { ok: errors.length === 0, errors };
}

/** Fill documented defaults. Call only on a config that passed validateConfig. */
export function withDefaults(config) {
  return {
    ...config,
    max_timeout_minutes: config.max_timeout_minutes ?? DEFAULTS.max_timeout_minutes,
    require_sha_pins: config.require_sha_pins ?? DEFAULTS.require_sha_pins,
    budget: {
      ...config.budget,
      ci_reserve_usd: config.budget.ci_reserve_usd ?? DEFAULTS.ci_reserve_usd,
      ci_deadline_seconds: config.budget.ci_deadline_seconds ?? DEFAULTS.ci_deadline_seconds,
      plugin_deadline_seconds: config.budget.plugin_deadline_seconds ?? DEFAULTS.plugin_deadline_seconds,
      prices_usd_per_minute: { ...DEFAULTS.prices_usd_per_minute, ...config.budget.prices_usd_per_minute },
    },
  };
}
