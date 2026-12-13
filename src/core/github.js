/**
 * GitHub HTTP port. Core code calls `http.get(path, {signal})` and gets
 * `{status, json}`. Tests inject a recorded-fixture implementation, so no
 * test needs a network stub.
 */
export function createHttp({ token, env = process.env, baseUrl = env.GITHUB_API_URL || 'https://api.github.com', fetchImpl = globalThis.fetch }) {
  baseUrl = baseUrl.replace(/\/+$/, '');
  return {
    async get(path, { signal } = {}) {
      const res = await fetchImpl(`${baseUrl}${path}`, {
        signal,
        headers: {
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'ci-guard',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      });
      const json = await res.json().catch(() => null);
      return { status: res.status, json };
    },
  };
}
