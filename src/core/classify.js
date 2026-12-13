import { matchAny } from './glob.js';

function classMatches(cls, path) {
  return matchAny(cls.globs, path) && !matchAny(cls.not_globs, path);
}

/**
 * Classify changed paths (design 7.2).
 * Callers list a rename as a delete of the old path and an add of the new path
 * (`git diff --no-renames`), so each path is classified on its own.
 * @returns {{classes: string[], jobs: string[]}} jobs in config `jobs` order
 */
export function classify(config, files) {
  const names = new Set();
  const jobs = new Set();
  const add = (cls) => {
    names.add(cls.name);
    for (const j of cls.jobs) jobs.add(j);
  };

  if (!files || files.length === 0) {
    add(config.default_class);
  } else {
    for (const path of files) {
      for (const cls of config.classes) {
        if (cls.additive && classMatches(cls, path)) add(cls);
      }
      const first = config.classes.find((c) => !c.additive && classMatches(c, path));
      add(first ?? config.default_class);
    }
  }
  return {
    classes: [...names],
    jobs: config.jobs.filter((j) => jobs.has(j)),
  };
}
