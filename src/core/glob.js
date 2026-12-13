// Glob subset (design 7.2): `*` matches inside one path segment, `**/` matches
// zero or more directories, a bare `**` matches anything, all else is literal.

const cache = new Map();

function escapeLiteral(ch) {
  return /[\\^$.*+?()[\]{}|/]/.test(ch) ? `\\${ch}` : ch;
}

export function globToRegExp(glob) {
  let re = '';
  let i = 0;
  while (i < glob.length) {
    if (glob.startsWith('**/', i)) {
      re += '(?:.*/)?';
      i += 3;
    } else if (glob.startsWith('**', i)) {
      re += '.*';
      i += 2;
    } else if (glob[i] === '*') {
      re += '[^/]*';
      i += 1;
    } else {
      re += escapeLiteral(glob[i]);
      i += 1;
    }
  }
  return new RegExp(`^${re}$`);
}

export function matchGlob(glob, path) {
  let re = cache.get(glob);
  if (!re) {
    re = globToRegExp(glob);
    cache.set(glob, re);
  }
  return re.test(path);
}

export function matchAny(globs, path) {
  return (globs ?? []).some((g) => matchGlob(g, path));
}
