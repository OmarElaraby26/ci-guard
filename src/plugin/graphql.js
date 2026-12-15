/**
 * Minimal GraphQL document scanner. It finds the root fields of every
 * mutation (and rejects subscriptions and anything it cannot read), with the
 * argument tokens of each root field, so a rule can check `isDraft: true` or
 * read a `pullRequestId`.
 */

function lex(src) {
  const toks = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (/[\s,]/.test(c) || c === '﻿') i++;
    else if (c === '#') {
      while (i < n && src[i] !== '\n') i++;
    } else if (c === '"') {
      if (src.startsWith('"""', i)) {
        const e = src.indexOf('"""', i + 3);
        if (e < 0) return null;
        toks.push({ t: 'str', v: src.slice(i + 3, e) });
        i = e + 3;
      } else {
        let j = i + 1;
        let v = '';
        while (j < n && src[j] !== '"') {
          if (src[j] === '\\') {
            v += src[j + 1] ?? '';
            j += 2;
          } else v += src[j++];
        }
        if (j >= n) return null;
        toks.push({ t: 'str', v });
        i = j + 1;
      }
    } else if (src.startsWith('...', i)) {
      toks.push({ t: 'p', v: '...' });
      i += 3;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
      toks.push({ t: 'name', v: src.slice(i, j) });
      i = j;
    } else if (c === '$' || c === '-' || /[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_.+-]/.test(src[j])) j++;
      toks.push({ t: c === '$' ? 'var' : 'num', v: src.slice(i + (c === '$' ? 1 : 0), j) });
      i = j;
    } else if ('{}()[]:=!@|&'.includes(c)) {
      toks.push({ t: 'p', v: c });
      i++;
    } else return null;
  }
  return toks;
}

/** @returns {{ok:boolean, operations:{kind:string, fields:{name:string, args:object[]}[]}[]}} */
export function scan(src) {
  const toks = lex(src);
  if (!toks) return { ok: false, operations: [] };
  const ops = [];
  let i = 0;
  const skipBalanced = (open, close) => {
    const start = i;
    let d = 0;
    for (; i < toks.length; i++) {
      if (toks[i].t === 'p' && toks[i].v === open) d++;
      else if (toks[i].t === 'p' && toks[i].v === close && --d === 0) {
        i++;
        return toks.slice(start + 1, i - 1);
      }
    }
    return null;
  };
  while (i < toks.length) {
    const tk = toks[i];
    let kind;
    if (tk.t === 'p' && tk.v === '{') kind = 'query';
    else if (tk.t === 'name' && ['query', 'mutation', 'subscription'].includes(tk.v)) {
      kind = tk.v;
      i++;
      if (toks[i]?.t === 'name') i++;
      if (toks[i]?.v === '(') if (!skipBalanced('(', ')')) return { ok: false, operations: [] };
      while (toks[i]?.v === '@') {
        i += 2;
        if (toks[i]?.v === '(') if (!skipBalanced('(', ')')) return { ok: false, operations: [] };
      }
    } else if (tk.t === 'name' && tk.v === 'fragment') {
      while (i < toks.length && toks[i].v !== '{') i++;
      if (!skipBalanced('{', '}')) return { ok: false, operations: [] };
      continue;
    } else return { ok: false, operations: [] };
    const body = skipBalanced('{', '}');
    if (!body) return { ok: false, operations: [] };
    const op = { kind, fields: [] };
    ops.push(op);
    if (kind === 'query') continue;
    // root fields of the selection set, at depth 0 of `body`
    let k = 0;
    while (k < body.length) {
      const b = body[k];
      if (b.t === 'p' && b.v === '...') return { ok: false, operations: ops };
      if (b.t !== 'name') return { ok: false, operations: ops };
      let name = b.v;
      k++;
      if (body[k]?.v === ':') {
        name = body[k + 1]?.v;
        k += 2;
      }
      const field = { name, args: [] };
      if (body[k]?.v === '(') {
        let d = 0;
        const s = k;
        for (; k < body.length; k++) {
          if (body[k].t === 'p' && body[k].v === '(') d++;
          else if (body[k].t === 'p' && body[k].v === ')' && --d === 0) {
            k++;
            break;
          }
        }
        field.args = body.slice(s + 1, k - 1);
      }
      while (body[k]?.v === '@') {
        k += 2;
        if (body[k]?.v === '(') {
          let d = 0;
          for (; k < body.length; k++) {
            if (body[k].t === 'p' && body[k].v === '(') d++;
            else if (body[k].t === 'p' && body[k].v === ')' && --d === 0) {
              k++;
              break;
            }
          }
        }
      }
      if (body[k]?.v === '{') {
        let d = 0;
        for (; k < body.length; k++) {
          if (body[k].t === 'p' && body[k].v === '{') d++;
          else if (body[k].t === 'p' && body[k].v === '}' && --d === 0) {
            k++;
            break;
          }
        }
      }
      op.fields.push(field);
    }
  }
  return { ok: true, operations: ops };
}

/** Value tokens for `key:` inside a root field's argument tokens, or null. */
export function argValue(args, key) {
  for (let i = 0; i < args.length - 2; i++) {
    if (args[i].t === 'name' && args[i].v === key && args[i + 1].v === ':') return args[i + 2];
  }
  return null;
}
