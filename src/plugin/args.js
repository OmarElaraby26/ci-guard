/**
 * Generic CLI argument splitter. `valueFlags` holds the flags that take a
 * value, spelled with their dashes ('-R', '--repo'). A flag that is not in the
 * set is boolean, except that a cluster of short flags ('-fd') is split into
 * letters. Returns { pos, flags } where pos is [{v, dyn}] and flags is
 * [{name, value, dyn}] (value is null for a boolean flag).
 */
export function splitArgs(args, dyn, valueFlags) {
  const pos = [];
  const flags = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const d = dyn[i] ?? false;
    if (a === '--') {
      for (let j = i + 1; j < args.length; j++) pos.push({ v: args[j], dyn: dyn[j] ?? false });
      break;
    }
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('=');
      if (eq > 0) flags.push({ name: a.slice(0, eq), value: a.slice(eq + 1), dyn: d });
      else if (valueFlags.has(a)) {
        flags.push({ name: a, value: args[i + 1] ?? '', dyn: dyn[i + 1] ?? false });
        i++;
      } else flags.push({ name: a, value: null, dyn: d });
      continue;
    }
    if (a.startsWith('-') && a.length > 1) {
      let handled = false;
      for (let k = 1; k < a.length; k++) {
        const f = `-${a[k]}`;
        if (valueFlags.has(f)) {
          const rest = a.slice(k + 1).replace(/^=/, '');
          if (rest) flags.push({ name: f, value: rest, dyn: d });
          else {
            flags.push({ name: f, value: args[i + 1] ?? '', dyn: dyn[i + 1] ?? false });
            i++;
          }
          handled = true;
          break;
        }
        flags.push({ name: f, value: null, dyn: d });
      }
      if (handled) continue;
      continue;
    }
    pos.push({ v: a, dyn: d });
  }
  return { pos, flags };
}

export function flagValue(flags, ...names) {
  for (let i = flags.length - 1; i >= 0; i--) if (names.includes(flags[i].name)) return flags[i];
  return null;
}

export function hasFlag(flags, ...names) {
  return flags.some((f) => names.includes(f.name));
}
