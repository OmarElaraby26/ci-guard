/**
 * Approval records. One JSON file per approval in <data>/approvals/.
 * Single use: a gate claims a record by renaming it to `<nonce>.json.used`,
 * which only one process can win. Every grant and use is appended to
 * <data>/approvals.log.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, lstatSync, appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

export const ACTIONS = new Set(['ready', 'rerun', 'update']);
export const DEFAULT_TTL_SECONDS = 3600;

const STR = (v) => typeof v === 'string' && v.length > 0;

export function approvalsDir(dataDir) {
  return join(dataDir, 'approvals');
}

export function writeRecord(dataDir, rec, { now = Date.now(), ttl = DEFAULT_TTL_SECONDS } = {}) {
  const nonce = randomBytes(16).toString('hex');
  const full = {
    version: 1,
    ...rec,
    ts: new Date(now).toISOString(),
    expires_at: new Date(now + ttl * 1000).toISOString(),
    nonce,
    used: false,
  };
  const dir = approvalsDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, `${nonce}.json`), JSON.stringify(full), { mode: 0o600, flag: 'wx' });
  log(dataDir, { event: 'grant', nonce, action: full.action, repo: full.repo, target: full.target, head_sha: full.head_sha, prompt_id: rec.prompt_id, prompt: rec.prompt });
  return full;
}

export function log(dataDir, entry) {
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    appendFileSync(join(dataDir, 'approvals.log'), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
  } catch {
    // the log is detective only
  }
}

/** Shape check for a record read from disk. Returns an error string or null. */
export function validateShape(rec, fileNonce) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return 'not an object';
  if (rec.version !== 1) return 'unknown version';
  if (!ACTIONS.has(rec.action)) return 'unknown action';
  if (!STR(rec.repo) || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(rec.repo)) return 'bad repo';
  if (!STR(rec.target) || !/^[1-9]\d{0,18}$/.test(rec.target)) return 'bad target';
  if (!/^[0-9a-f]{40}$/.test(rec.head_sha ?? '')) return 'bad head sha';
  if (!STR(rec.session_id)) return 'no session id';
  if (!Number.isInteger(rec.cc_pid) || rec.cc_pid <= 1) return 'bad cc_pid';
  if (!/^\d+$/.test(rec.cc_start ?? '')) return 'bad cc_start';
  if (!/^[0-9a-f]{32}$/.test(rec.nonce ?? '') || rec.nonce !== fileNonce) return 'bad nonce';
  if (rec.used !== false) return 'already used';
  if (Number.isNaN(Date.parse(rec.expires_at))) return 'bad expiry';
  return null;
}

/**
 * Find and claim records for a list of needs. Either every need gets a record
 * and all are claimed, or none is. Returns {ok:true, used:[rec]} or
 * {ok:false, missing:need}.
 */
export function claim(dataDir, needs, { sessionId, pair, now = Date.now(), uid = process.getuid?.() }) {
  const dir = approvalsDir(dataDir);
  let names;
  try {
    names = readdirSync(dir).filter((n) => /^[0-9a-f]{32}\.json$/.test(n));
  } catch {
    names = [];
  }
  const records = [];
  for (const n of names) {
    const file = join(dir, n);
    try {
      const st = lstatSync(file);
      if (!st.isFile() || (uid !== undefined && st.uid !== uid)) continue;
      const rec = JSON.parse(readFileSync(file, 'utf8'));
      if (validateShape(rec, n.slice(0, -5))) continue;
      records.push({ file, rec });
    } catch {
      // unreadable or malformed: not a record
    }
  }
  const chosen = [];
  for (const need of needs) {
    const target = need.action === 'rerun' ? need.runId : need.pr;
    const live = need.live;
    const hit = records.find(
      ({ file, rec }) =>
        !chosen.some((c) => c.file === file) &&
        rec.action === need.action &&
        rec.repo.toLowerCase() === need.repo.toLowerCase() &&
        rec.target === target &&
        rec.head_sha === live &&
        rec.session_id === sessionId &&
        rec.cc_pid === pair.pid &&
        rec.cc_start === pair.start &&
        Date.parse(rec.expires_at) > now,
    );
    if (!hit) return { ok: false, missing: need };
    chosen.push(hit);
  }
  const claimed = [];
  for (const c of chosen) {
    try {
      renameSync(c.file, `${c.file}.used`);
      claimed.push(c.rec);
    } catch {
      return { ok: false, missing: needs[0], raced: true };
    }
  }
  for (const rec of claimed) log(dataDir, { event: 'use', nonce: rec.nonce, action: rec.action, repo: rec.repo, target: rec.target, head_sha: rec.head_sha });
  return { ok: true, used: claimed };
}
