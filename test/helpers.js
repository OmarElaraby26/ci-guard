import { readFileSync } from 'node:fs';

export const fixture = (rel) => readFileSync(new URL(`./fixtures/${rel}`, import.meta.url), 'utf8');
export const jsonFixture = (rel) => JSON.parse(fixture(rel));

/** A GitHub HTTP port that serves recorded responses by path. No network. */
export function recordedHttp(routes, log = []) {
  return {
    async get(path) {
      log.push(path);
      const key = path.replace(/[?&]per_page=\d+&page=\d+/, '').replace(/&?per_page=\d+&page=\d+/, '');
      const page = Number(/[?&]page=(\d+)/.exec(path)?.[1] ?? 1);
      let hit = routes[`${key}#${page}`] ?? routes[key];
      if (typeof hit === 'function') hit = hit(path);
      if (!hit) return { status: 404, json: { message: 'Not Found' } };
      return hit.status ? hit : { status: 200, json: hit };
    },
  };
}
