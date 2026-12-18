/**
 * Process binding (design 10.5, ADR-0002 decision 5, build task T8).
 *
 * The identity of a Claude Code session's process is the pair (pid, start
 * time) of the process that spawned the hook command. It is found by the
 * proved spawn-chain shape, never by process name:
 *
 *   spawner (Claude Code)
 *     -> sh -c '${CLAUDE_PLUGIN_ROOT}/hooks/run.sh <mode>'   (fixed wrapper)
 *       -> run.sh <mode>                                      (not exec'd)
 *         -> node dist/index.cjs <mode>                       (this process)
 *
 * run.sh exports CI_GUARD_RUNSH_PID=$$, so the walk can check that its parent
 * is that script. Any other shape returns an error and callers fail closed.
 * Linux only. Where /proc is missing the reader returns null and the result is
 * an error, so macOS fails closed until its chain is proved.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

/** Read pid facts from /proc. Returns {pid, ppid, start, argv} or null. */
export function readProcLinux(pid, procRoot = '/proc') {
  try {
    const stat = readFileSync(`${procRoot}/${pid}/stat`, 'utf8');
    const rp = stat.lastIndexOf(')');
    const f = stat.slice(rp + 2).split(' ');
    const ppid = Number(f[1]);
    const start = f[19]; // field 22 of the stat line
    const argv = readFileSync(`${procRoot}/${pid}/cmdline`, 'utf8').split('\0');
    if (argv[argv.length - 1] === '') argv.pop();
    if (!Number.isInteger(ppid) || !/^\d+$/.test(start ?? '')) return null;
    return { pid: Number(pid), ppid, start, argv };
  } catch {
    return null;
  }
}

/**
 * @returns {{ok:true, pid:number, start:string} | {ok:false, error:string}}
 */
export function spawnerPair({ selfPid = process.pid, env = process.env, read = readProcLinux } = {}) {
  const fail = (error) => ({ ok: false, error });
  const self = read(selfPid);
  if (!self) return fail('the process table is not readable on this platform');
  const runShPid = Number(env.CI_GUARD_RUNSH_PID);
  if (!Number.isInteger(runShPid) || self.ppid !== runShPid) return fail('the hook was not started by run.sh');
  const runsh = read(runShPid);
  if (!runsh) return fail('run.sh is not readable');
  const script = runsh.argv.findIndex((a) => a.endsWith('/hooks/run.sh'));
  if (script < 0 || script !== runsh.argv.length - 2) return fail('run.sh has an unexpected command line');
  const mode = runsh.argv[runsh.argv.length - 1];
  const wrapper = read(runsh.ppid);
  if (!wrapper) return fail('the hook wrapper is not readable');
  if (wrapper.argv.length !== 3 || wrapper.argv[1] !== '-c' || wrapper.argv[2] !== `\${CLAUDE_PLUGIN_ROOT}/hooks/run.sh ${mode}`) {
    return fail('the spawn chain does not have the proved shape (sh -c wrapper)');
  }
  if (basename(wrapper.argv[0]).length === 0) return fail('the wrapper has no command name');
  if (wrapper.ppid <= 1) return fail('the hook wrapper has no parent');
  const spawner = read(wrapper.ppid);
  if (!spawner) return fail('the spawner of the hook is not readable');
  return { ok: true, pid: spawner.pid, start: spawner.start };
}
