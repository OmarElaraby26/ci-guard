---
id: AgDR-0001
timestamp: 2026-12-13T16:30:00Z
agent: platform-engineer
model: claude-sonnet-5-5
session: 74379756-d72f-4464-9054-f7c87528c83e
trigger: user-prompt
status: executed
category: tech-stack
---

# Core library, bundling and CI choices

> In the context of building the core library and the two JavaScript actions (ticket #4), facing a choice of schema validator, YAML parser, bundler and CI layout, I decided on Ajv 2020, `yaml`, esbuild and one CI workflow with a dist-staleness check, to achieve a small committed bundle that matches design sections 7, 13 and 14, accepting a 3 MB guard bundle and a pinned `@actions/cache` 6.2.0.

## Context

- Design section 7.1 requires a JSON Schema 2020-12 validator and the maintained `yaml` package. It leaves the validator open (build task T7).
- A JavaScript action runs without an install step, so `dist/` is committed and CI must fail when it is stale (design section 14).
- `npm audit` is a CI check (design section 13). `@actions/cache` 6.3.0 pulls a `minimatch` version with two moderate advisories. 6.2.0 does not.

## Options Considered

| Option | Pros | Cons |
|--------|------|------|
| Ajv 8 (`ajv/dist/2020`) | Supports 2020-12. Maintained, MIT. Strict mode rejects schema typos. Collects every error | Larger than a hand-written check |
| `@cfworker/json-schema` | Small | Fewer users. Less strict about the schema itself |
| Hand-written validation | No dependency | Drifts from the schema file. The design rejects hand-written parsers |
| esbuild bundle to CommonJS (chosen) | One file per action. Deterministic. No post-install step in consumers. Fast | A large generated file in git |
| `@vercel/ncc` | Common for actions | Slower. More moving parts. Larger dependency tree |
| `@actions/cache` 6.3.0 | Newest | Fails `npm audit` at moderate level |
| `@actions/cache` 6.2.0 (chosen) | Clean audit | Must be revisited when 6.3.x fixes its transitive dependency |

## Decision

Chosen: **Ajv 8 with the 2020 dialect, `yaml` 2, esbuild to CommonJS, `@actions/cache` 6.2.0, and one CI workflow** with these jobs: tests with an 80 percent line-coverage floor on `src/core`, lint, audit, a dist-staleness check, `actionlint` pinned by checksum, and a self-test that runs both actions from this repository.

Each remote action in the workflow is pinned to a commit SHA.

## Consequences

- The guard bundle is about 3 MB because of `@actions/cache`. Download cost is small on a GitHub runner.
- The cache key carries `run_attempt` as well as `run_id` (design 7.4 names only `run_id`). A re-run attempt can then save its own entry. This is a small deviation from the design text.
- A cache entry is saved only when the cache missed or the entry grew, so a second guard call in the same job does not collide on the key.
- `shell-quote` is not a dependency of this ticket. It belongs to the plugin build. Its fitness is recorded in `docs/proofs/ci-guard-4.md`.

## Amendment 2026-12-30 (#44): the audit fails on high and critical advisories only

GitHub reviewed advisory GHSA-2gwh-2hvc-7qgh (moderate) on 2026-12-22. It covers `@actions/glob` 0.5.0 to 0.7.0, which `@actions/cache` 6.2.0 brings in, and it has no patched version. The audit step then failed on every pull request.

- The affected function receives only folder paths of the runner, so pull request content cannot reach it.
- `@actions/cache` 6.3.0 keeps the advisory and adds two moderate ones. `@actions/cache` 4.1.0 brings two high advisories.
- Forcing `@actions/glob` 0.4.0 with an override, followed by `npm audit fix`, gives a clean audit. It is rejected because the affected function in 0.4.0 is identical to the one in 0.6.1. The override would hide the flaw, not fix it.

Decision: keep `@actions/cache` 6.2.0 and run `npm audit --audit-level=high`. A new moderate advisory no longer blocks a pull request, so a person must read the audit log to see it. Go back to `moderate` when a release contains the upstream fix ([actions/toolkit#2057](https://github.com/actions/toolkit/pull/2057)).

## Artifacts

- Ticket: #4
- Design: `docs/design/ci-guard.md`, ADR: `docs/adr/0001-layered-ci-guard.md`
