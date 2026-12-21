/**
 * Slice 1 rules for the Bash gate.
 *   E1  PRs open as drafts
 *   E2  ready for review needs a typed approval (ready)
 *   E4  re-runs need a typed approval (rerun)
 *   D   unrecognised GitHub write calls through `gh api`, curl and wget are denied
 *   C   no nested claude session, no keystroke injection (backstop)
 *
 * analyze(commands, ctx) returns { denies: [{code, reason}], needs: [...] }.
 * A need is { action: 'ready'|'rerun', repo, pr | runId, command } and is met
 * by a typed approval (see approvals.js).
 */
import { basename } from './shell.js';
import { splitArgs, flagValue, hasFlag } from './args.js';
import { scan, argValue } from './graphql.js';

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const PR_CREATE_VALUE = new Set(['-t', '--title', '-b', '--body', '-F', '--body-file', '-B', '--base', '-H', '--head', '-a', '--assignee', '-l', '--label', '-m', '--milestone', '-p', '--project', '-r', '--reviewer', '-T', '--template', '-R', '--repo']);
const API_VALUE = new Set(['-X', '--method', '-f', '--raw-field', '-F', '--field', '-H', '--header', '-q', '--jq', '-t', '--template', '--input', '--cache', '--hostname', '-p', '--preview']);
const RERUN_VALUE = new Set(['-j', '--job', '-R', '--repo']);
const REPO_VALUE = new Set(['-R', '--repo']);

const deny = (code, reason) => ({ code, reason });

// Built-in aliases of gh subcommands, from the ALIASES section of `gh <group> <verb> --help` on
// gh 2.45.0. Only groups that hold a guarded subcommand are listed. The one alias of a guarded
// subcommand is `pr new` for `pr create`. Every other guarded subcommand (pr ready, pr
// update-branch, run rerun, api, alias set, alias import, alias delete) has no alias. An alias
// is resolved to its canonical verb before the rules run, so a guarded command cannot dodge a
// rule by its alternative spelling. A test pins this table so a new alias must be added here.
export const GH_ALIASES = { pr: { new: 'create', ls: 'list' }, run: { ls: 'list' } };
const canonicalVerb = (group, verb) => GH_ALIASES[group]?.[verb] ?? verb;

// Value-taking flags per guarded command, to tell `--help` from a flag value.
const HELP_VALUE_FLAGS = {
  'pr create': PR_CREATE_VALUE,
  'pr ready': REPO_VALUE,
  'pr update-branch': REPO_VALUE,
  'run rerun': RERUN_VALUE,
};

export async function analyze(commands, ctx) {
  const out = { denies: [], needs: [] };
  let cwd = ctx.cwd;
  let pushes = false;
  for (const cmd of commands) {
    const name = basename(cmd.argv[0]);
    if (name === 'cd' && cmd.argv[1] && !cmd.dyn[1]) {
      cwd = cmd.argv[1].startsWith('/') ? cmd.argv[1] : `${cwd.replace(/\/$/, '')}/${cmd.argv[1]}`;
      continue;
    }
    if (cmd.stdinDyn) {
      out.denies.push(
        deny(
          'E-stdin',
          cmd.stdinDyn === 'shell'
            ? "ci-guard: a shell that reads commands from stdin runs text the gate cannot read (stdin from a file, a variable, command output or a descriptor). Pass the command as `sh -c '...'` text, or as a literal here-string, here-doc, echo or printf, so the gate can check it."
            : 'ci-guard: this command runs text that comes from stdin or an expansion inside a group fed on stdin, and the gate cannot read it. Pass the command as literal text so the gate can check it.',
        ),
      );
    }
    if (name === 'git' && isGitPush(cmd.argv)) pushes = true;
    const c = { ...ctx, cwd };
    const needsBefore = out.needs.length;
    try {
      if (name === 'gh') await ghCommand(cmd, c, out);
      else if (name === 'curl' || name === 'wget') curlCommand(cmd, out);
      else claudeAndInjection(cmd, name, out);
    } catch (e) {
      out.denies.push(deny('ERR', `ci-guard could not evaluate this command (${e.message}). Failing closed.`));
    }
    // A typed approval is single use. A command the shell can run more than once from this
    // one check (a loop body, a function, watch, xargs, find -exec) cannot be bound to it.
    if (cmd.repeat && out.needs.length > needsBefore) {
      const gated = out.needs.splice(needsBefore);
      for (const n of gated) {
        out.denies.push(
          deny('E-repeat', `ci-guard: \`${n.action}\` needs a single-use approval and may not run in a loop, a function, or under watch, xargs, parallel, repeat or find -exec. Run it once, as its own command.`),
        );
      }
    }
  }
  // The approval is bound to the head read before this command runs. A push in the same
  // command line can move the head, so a ready or update after it would apply to a head the
  // owner never approved. Ask for the push and the ready or update as separate commands.
  if (pushes && out.needs.some((n) => n.action === 'ready' || n.action === 'update')) {
    out.needs = out.needs.filter((n) => n.action !== 'ready' && n.action !== 'update');
    out.denies.push(
      deny('E-push-ready', 'ci-guard: a `git push` and a ready or branch update in one command can apply the approval to a head the owner did not approve. Run the push first, then run the ready or update as a separate command.'),
    );
  }
  return out;
}

// `git push` with its global options skipped (`git -C dir push`, `git -c k=v push`).
function isGitPush(argv) {
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path'].includes(a)) i++;
    else if (!a.startsWith('-')) return a === 'push';
  }
  return false;
}

// ---------------------------------------------------------------- rule C

const CLAUDE_DENY_FLAGS = new Set(['-p', '--print', '-r', '--resume', '-c', '--continue', '--session-id']);
const CLAUDE_OK_SUBCOMMANDS = new Set(['plugin', 'plugins', 'mcp', 'doctor', 'update', 'upgrade', 'install', 'config', 'agents', 'auth', 'setup-token']);

function claudeAndInjection(cmd, name, out) {
  const rest = cmd.argv.slice(1);
  const isNpx = ['npx', 'pnpm', 'bunx', 'yarn'].includes(name) && rest.some((a) => /(^|\/)@anthropic-ai\/claude-code(@|$)/.test(a));
  if (isNpx) {
    out.denies.push(deny('C-claude', 'ci-guard: running a nested Claude Code session from Bash is denied.'));
    return;
  }
  if (name === 'claude' || name === 'claude-code') {
    const { pos, flags } = splitArgs(rest, cmd.dyn.slice(1), new Set(['--model', '--plugin-dir', '--setting-sources', '--permission-mode', '--output-format', '--append-system-prompt']));
    const first = pos[0]?.v;
    const bad =
      flags.some((f) => CLAUDE_DENY_FLAGS.has(f.name) || f.name.startsWith('--resume=') || f.name.startsWith('--session-id=') || f.name.startsWith('--print=')) ||
      first === 'attach' ||
      (first !== undefined && !CLAUDE_OK_SUBCOMMANDS.has(first));
    if (bad) {
      out.denies.push(
        deny(first === 'attach' ? 'C-attach' : 'C-claude', 'ci-guard: starting, resuming or attaching to a Claude Code session from Bash is denied.'),
      );
    }
    return;
  }
  const a = rest;
  const sub = firstPositional(name, a);
  if (name === 'tmux' && ['send-keys', 'send', 'paste-buffer', 'pasteb'].includes(sub)) out.denies.push(inject(name));
  else if (name === 'screen' && a.includes('-X') && a.includes('stuff')) out.denies.push(inject(name));
  else if (name === 'screen' && a.some((x) => /^-[A-Za-z]*X[A-Za-z]*$/.test(x)) && a.includes('stuff')) out.denies.push(inject(name));
  else if ((name === 'kitty' || name === 'kitten') && a.includes('@') && a.includes('send-text')) out.denies.push(inject(name));
  else if (name === 'wezterm' && a.includes('cli') && a.includes('send-text')) out.denies.push(inject(name));
  else if (name === 'xdotool' || name === 'ydotool') out.denies.push(inject(name));
}

function firstPositional(name, args) {
  if (name !== 'tmux') return args.find((x) => !x.startsWith('-'));
  for (let i = 0; i < args.length; i++) {
    if (['-L', '-S', '-f', '-c', '-T'].includes(args[i])) i++;
    else if (!args[i].startsWith('-')) return args[i];
  }
  return undefined;
}

const inject = (name) => deny('C-inject', `ci-guard: ${name} keystroke injection is denied. A typed approval must come from a person.`);

// ---------------------------------------------------------------- curl / wget

function curlCommand(cmd, out) {
  const text = cmd.argv.join(' ');
  if (!/(^|[/@\s])api\.github\.com/.test(text) && !/uploads\.github\.com/.test(text)) return;
  const a = cmd.argv.slice(1);
  const method = (() => {
    for (let i = 0; i < a.length; i++) {
      if (['-X', '--request', '--method'].includes(a[i])) return (a[i + 1] ?? '').toUpperCase();
      const m = /^(?:--request=|--method=|-X)(.+)$/.exec(a[i]);
      if (m) return m[1].toUpperCase();
    }
    return null;
  })();
  const body = a.some((x) => /^(-d|--data|--data-[a-z]+|-F|--form|--form-string|-T|--upload-file|--json|--post-data|--post-file|--body-data|--body-file)(=|$)/.test(x) || /^-d./.test(x));
  const isGraphql = /\/graphql(\?|$|\s)/.test(text);
  if ((method && !['GET', 'HEAD'].includes(method)) || body || isGraphql) {
    out.denies.push(deny('D-curl', 'ci-guard: GitHub API writes through curl or wget are denied. Use `gh api` for a call on the allow list.'));
  }
}

// ---------------------------------------------------------------- gh

async function ghCommand(cmd, ctx, out) {
  const args = cmd.argv.slice(1);
  const dyn = cmd.dyn.slice(1);
  const head = splitArgs(args, dyn, new Set([...REPO_VALUE, '--hostname']));
  const group = head.pos[0]?.v;
  const verb = canonicalVerb(group, head.pos[1]?.v);
  const valueFlags = HELP_VALUE_FLAGS[`${group} ${verb}`] ?? (group === 'api' ? API_VALUE : null);
  if (valueFlags && showsHelp(args, dyn, group === 'api' ? 1 : 2, valueFlags)) return; // prints help, runs nothing
  if (group === 'alias' && ['set', 'import', 'delete'].includes(verb)) {
    out.denies.push(deny('D-alias', 'ci-guard: `gh alias` changes are denied, because an alias can hide a guarded command.'));
    return;
  }
  if (group === 'pr' && verb === 'create') return prCreate(args, dyn, cmd, ctx, out);
  if (group === 'pr' && verb === 'ready') return prReady(args, dyn, cmd, ctx, out);
  if (group === 'pr' && verb === 'update-branch') return prUpdateBranch(args, dyn, cmd, ctx, out);
  if (group === 'run' && verb === 'rerun') return runRerun(args, dyn, cmd, ctx, out);
  if (group === 'api') return ghApiCall(args, dyn, cmd, ctx, out);
}

// `--help` or `-h` as a flag of its own, not the value of another flag. gh prints the help text
// and runs nothing. The group and verb are skipped by position, so flags before them
// (`gh -R o/r pr ...`) do not shift the offset.
function showsHelp(args, dyn, skip, valueFlags) {
  const before = new Set([...valueFlags, '--hostname']);
  let seen = 0;
  const rest = [];
  const restDyn = [];
  for (let i = 0; i < args.length; i++) {
    if (seen < skip) {
      if (!args[i].startsWith('-')) seen++;
      else if (before.has(args[i])) i++;
      continue;
    }
    rest.push(args[i]);
    restDyn.push(dyn[i]);
  }
  const { flags } = splitArgs(rest, restDyn, valueFlags);
  return flags.some((f) => !f.dyn && f.value === null && (f.name === '--help' || f.name === '-h'));
}

function repoFrom(flags, cmd, ctx) {
  const f = flagValue(flags, '-R', '--repo');
  if (f) return f.dyn ? null : f.value;
  const e = cmd.env.GH_REPO;
  if (e) return e.dyn ? null : e.value;
  if (ctx.env.GH_REPO) return ctx.env.GH_REPO;
  return ctx.repoFromCwd(ctx.cwd);
}

function prCreate(args, dyn, cmd, ctx, out) {
  const { flags } = splitArgs(args.slice(2), dyn.slice(2), PR_CREATE_VALUE);
  const draft = flags.some((f) => {
    if (f.dyn) return false;
    if (f.name === '--draft') return f.value === null || f.value === 'true';
    if (f.name === '-d') return f.value === null || f.value === 'true';
    return false;
  });
  if (!draft) out.denies.push(deny('E1', 'ci-guard: a pull request must open as a draft. Add --draft.'));
}

async function resolvePr(pos, flags, cmd, ctx, out, code, what) {
  let repo = repoFrom(flags, cmd, ctx);
  let spec = pos[0];
  if (spec?.dyn) {
    out.denies.push(deny(code, `ci-guard: cannot read the PR argument of \`${what}\`. Give a PR number.`));
    return null;
  }
  const url = spec && /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(spec.v);
  if (url) {
    repo = url[1];
    spec = { v: url[2] };
  }
  if (!repo || !REPO_RE.test(repo)) {
    out.denies.push(deny(code, `ci-guard: cannot tell which repository \`${what}\` targets. Pass -R owner/repo.`));
    return null;
  }
  const pr = await ctx.prNumber(repo, spec?.v, ctx.cwd);
  if (!pr) {
    out.denies.push(deny(code, `ci-guard: cannot resolve the PR for \`${what}\`. Give a PR number.`));
    return null;
  }
  return { repo, pr: String(pr) };
}

async function prReady(args, dyn, cmd, ctx, out) {
  const { pos, flags } = splitArgs(args.slice(2), dyn.slice(2), REPO_VALUE);
  if (hasFlag(flags, '--undo')) return; // converting to draft saves CI
  const t = await resolvePr(pos, flags, cmd, ctx, out, 'E2', 'gh pr ready');
  if (t) out.needs.push({ action: 'ready', repo: t.repo, pr: t.pr });
}

// Updating a branch pushes a merge commit and starts CI. A draft runs the
// fast tier only, so it passes. A ready PR starts a full run and needs a typed approval.
async function updateBranchNeed(repo, pr, ctx, out) {
  let info;
  try {
    info = await ctx.api(`repos/${repo}/pulls/${pr}`);
  } catch {
    info = null;
  }
  if (!info || typeof info.draft !== 'boolean') {
    out.denies.push(deny('E5-update', `ci-guard: cannot read whether ${repo} PR #${pr} is a draft, so the branch update is denied. Failing closed.`));
    return;
  }
  if (!info.draft) out.needs.push({ action: 'update', repo, pr: String(pr) });
}

async function prUpdateBranch(args, dyn, cmd, ctx, out) {
  const { pos, flags } = splitArgs(args.slice(2), dyn.slice(2), REPO_VALUE);
  const t = await resolvePr(pos, flags, cmd, ctx, out, 'E5-update', 'gh pr update-branch');
  if (t) await updateBranchNeed(t.repo, t.pr, ctx, out);
}

async function runRerun(args, dyn, cmd, ctx, out) {
  const { pos, flags } = splitArgs(args.slice(2), dyn.slice(2), RERUN_VALUE);
  const repo = repoFrom(flags, cmd, ctx);
  if (!repo || !REPO_RE.test(repo)) {
    out.denies.push(deny('E4', 'ci-guard: cannot tell which repository `gh run rerun` targets. Pass -R owner/repo.'));
    return;
  }
  const job = flagValue(flags, '-j', '--job');
  let runId = null;
  if (job && !job.dyn && /^\d+$/.test(job.value)) {
    const j = await ctx.api(`repos/${repo}/actions/jobs/${job.value}`);
    runId = j?.run_id ? String(j.run_id) : null;
  } else if (!job && pos[0] && !pos[0].dyn && /^\d+$/.test(pos[0].v)) runId = pos[0].v;
  if (!runId) {
    out.denies.push(deny('E4', 'ci-guard: name the run to re-run: `gh run rerun <run-id>`. The approval is bound to that run.'));
    return;
  }
  out.needs.push({ action: 'rerun', repo, runId });
}

// ---------------------------------------------------------------- gh api

async function readField(f, ctx) {
  // returns the string value, or null when it cannot be read
  if (f.dyn) return null;
  if ((f.kind === 'F' || f.kind === 'input') && f.value.startsWith('@')) {
    if (f.value === '@-') return null;
    return ctx.readFile(f.value.slice(1), ctx.cwd);
  }
  return f.value;
}

function collectFields(flags) {
  const fields = [];
  for (const f of flags) {
    if (['-f', '--raw-field', '-F', '--field'].includes(f.name) && f.value !== null) {
      const eq = f.value.indexOf('=');
      if (eq < 0) continue;
      fields.push({ key: f.value.slice(0, eq), value: f.value.slice(eq + 1), dyn: f.dyn, kind: f.name === '-F' || f.name === '--field' ? 'F' : 'f' });
    }
  }
  return fields;
}

async function ghApiCall(args, dyn, cmd, ctx, out) {
  const { pos, flags } = splitArgs(args.slice(1), dyn.slice(1), API_VALUE);
  const endpointTok = pos[0];
  const methodFlag = flagValue(flags, '-X', '--method');
  const fields = collectFields(flags);
  const input = flagValue(flags, '--input');
  const hasBody = fields.length > 0 || !!input;
  let method = methodFlag ? methodFlag.value.toUpperCase() : hasBody ? 'POST' : 'GET';
  if (methodFlag?.dyn) method = '?';
  if (!endpointTok || endpointTok.dyn) {
    if (method === 'GET') return;
    out.denies.push(deny('D-api', 'ci-guard: cannot read the endpoint of this `gh api` write call. Failing closed.'));
    return;
  }
  let path = endpointTok.v.replace(/^https:\/\/api\.github\.com\//, '').replace(/^\/+/, '').replace(/\?.*$/, '');
  const isGraphql = path === 'graphql';
  if (method === 'GET' && !isGraphql) return;
  if (method === 'GET' && isGraphql && !hasBody) return;
  if (method === 'HEAD') return;

  if (path.includes('{owner}') || path.includes('{repo}')) {
    const r = repoFrom(flags, cmd, ctx);
    if (!r || !REPO_RE.test(r)) {
      out.denies.push(deny('D-api', 'ci-guard: cannot resolve {owner}/{repo} in this `gh api` call. Failing closed.'));
      return;
    }
    const [o, n] = r.split('/');
    path = path.replaceAll('{owner}', o).replaceAll('{repo}', n);
  }
  if (isGraphql) return graphqlCall(fields, input, ctx, out);

  const body = await restBody(fields, input, ctx);
  const m = /^repos\/([^/]+\/[^/]+)\/(.*)$/.exec(path);
  const repo = m?.[1];
  const rest = m?.[2] ?? '';
  const allowDeny = (why) => out.denies.push(deny('D-api', `ci-guard: ${method} ${path} is not on the allow list (${why}). Only listed GitHub writes are allowed through \`gh api\`.`));
  if (!repo) return allowDeny('not a repository endpoint');

  if (method === 'POST' && rest === 'pulls') {
    if (body === null || !(body.draft === true || body.draft === 'true')) {
      out.denies.push(deny('E1', 'ci-guard: a pull request must open as a draft. Send `-F draft=true`.'));
    }
    return;
  }
  // Editing the title or body of a PR or an issue. Only the field names are checked, never
  // their values, so `-F body=@file` needs no readable file. With `--input` the JSON must be readable.
  // Any other key (state, base, ...) is denied.
  if (method === 'PATCH' && /^(pulls|issues)\/\d+$/.test(rest)) {
    const keys = await bodyKeys(fields, input, ctx);
    if (keys && keys.length > 0 && keys.every((k) => k === 'title' || k === 'body')) return;
    return allowDeny('only title and body may change, and the request body must be readable');
  }
  if (body === null) return allowDeny('the request body cannot be read');
  let g;
  if (method === 'POST' && (g = /^actions\/runs\/(\d+)\/(rerun|rerun-failed-jobs)$/.exec(rest))) {
    out.needs.push({ action: 'rerun', repo, runId: g[1] });
    return;
  }
  if (method === 'POST' && (g = /^actions\/jobs\/(\d+)\/rerun$/.exec(rest))) {
    const j = await ctx.api(`repos/${repo}/actions/jobs/${g[1]}`);
    if (!j?.run_id) {
      out.denies.push(deny('E4', 'ci-guard: cannot resolve the run of this job re-run. Failing closed.'));
      return;
    }
    out.needs.push({ action: 'rerun', repo, runId: String(j.run_id) });
    return;
  }
  // Labels
  if (method === 'POST' && /^issues\/\d+\/labels$/.test(rest)) return;
  if (method === 'DELETE' && /^issues\/\d+\/labels\/[^/]+$/.test(rest)) return;
  // Branch update: pushes a merge commit and starts CI
  if (method === 'PUT' && (g = /^pulls\/(\d+)\/update-branch$/.exec(rest))) {
    await updateBranchNeed(repo, g[1], ctx, out);
    return;
  }
  if (method === 'POST' && /^(issues|pulls)\/\d+\/comments$/.test(rest)) return;
  if (method === 'POST' && /^pulls\/\d+\/comments\/\d+\/replies$/.test(rest)) return;
  if (method === 'POST' && /^actions\/runs\/\d+\/(force-)?cancel$/.test(rest)) return;
  allowDeny('slice 1 allow list');
}

async function bodyKeys(fields, input, ctx) {
  if (input) {
    const b = await restBody([], input, ctx);
    return b ? Object.keys(b) : null;
  }
  for (const f of fields) if (f.dyn) return null;
  return fields.map((f) => f.key);
}

async function restBody(fields, input, ctx) {
  if (input) {
    if (input.dyn || input.value === '-') return null;
    const text = await ctx.readFile(input.value, ctx.cwd);
    if (text == null) return null;
    try {
      const j = JSON.parse(text);
      return j && typeof j === 'object' ? j : null;
    } catch {
      return null;
    }
  }
  const body = {};
  for (const f of fields) {
    const v = await readField(f, ctx);
    if (v === null) return null;
    body[f.key] = f.kind === 'F' && v === 'true' ? true : f.kind === 'F' && v === 'false' ? false : v;
  }
  return body;
}

const GQL_ALLOW = new Set(['addComment', 'addPullRequestReviewComment', 'convertPullRequestToDraft']);

async function graphqlCall(fields, input, ctx, out) {
  const bad = (reason) => out.denies.push(deny('D-graphql', `ci-guard: ${reason}`));
  let query;
  let vars = {};
  if (input) {
    if (input.dyn || input.value === '-') return bad('cannot read the GraphQL body (stdin or variable). Failing closed.');
    const text = await ctx.readFile(input.value, ctx.cwd);
    try {
      const j = JSON.parse(text ?? '');
      query = j.query;
      vars = j.variables ?? {};
    } catch {
      return bad('cannot parse the GraphQL body file. Failing closed.');
    }
  } else {
    for (const f of fields) {
      const v = await readField(f, ctx);
      if (v === null) return bad('a GraphQL field is built from a variable or stdin. Failing closed.');
      if (f.key === 'query') query = v;
      else vars[f.key] = f.kind === 'F' && v === 'true' ? true : v;
    }
  }
  if (typeof query !== 'string') return bad('no readable GraphQL query. Failing closed.');
  const doc = scan(query);
  if (!doc.ok) return bad('cannot read this GraphQL document. Failing closed.');
  for (const op of doc.operations) {
    if (op.kind === 'subscription') bad('GraphQL subscriptions are denied.');
    if (op.kind !== 'mutation') continue;
    for (const field of op.fields) {
      const name = field.name;
      if (name === 'createPullRequest') {
        const input0 = argValue(field.args, 'input');
        const idx = field.args.indexOf(input0);
        const toks = input0 && input0.v === '{' ? field.args.slice(idx) : [];
        const dr = argValue(toks, 'isDraft');
        const ok = dr && ((dr.t === 'name' && dr.v === 'true') || (dr.t === 'var' && (vars[dr.v] === true || vars[dr.v] === 'true')));
        if (!ok) out.denies.push(deny('E1', 'ci-guard: a pull request must open as a draft. Send `isDraft: true` in the mutation input.'));
      } else if (name === 'markPullRequestReadyForReview') {
        const input0 = argValue(field.args, 'input');
        const idx = field.args.indexOf(input0);
        const toks = input0 && input0.v === '{' ? field.args.slice(idx) : field.args;
        const idTok = argValue(toks, 'pullRequestId');
        let id = null;
        if (idTok?.t === 'str') id = idTok.v;
        else if (idTok?.t === 'var' && typeof vars[idTok.v] === 'string') id = vars[idTok.v];
        const info = id ? await ctx.nodeInfo(id) : null;
        if (!info) out.denies.push(deny('E2', 'ci-guard: cannot resolve the pull request of this markPullRequestReadyForReview call. Failing closed.'));
        else out.needs.push({ action: 'ready', repo: info.repo, pr: String(info.number) });
      } else if (!GQL_ALLOW.has(name)) {
        out.denies.push(deny('D-graphql', `ci-guard: the GraphQL mutation ${name} is not on the slice 1 allow list.`));
      }
    }
  }
}
