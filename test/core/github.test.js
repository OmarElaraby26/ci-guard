import test from 'node:test';
import assert from 'node:assert/strict';
import { createHttp } from '../../src/core/github.js';

test('sends the token and API version, returns status and json', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return { status: 200, json: async () => ({ ok: true }) };
  };
  const http = createHttp({ token: 'tok', baseUrl: 'https://api.example.test', fetchImpl });
  const res = await http.get('/repos/example-org/app/actions/runs');
  assert.deepEqual(res, { status: 200, json: { ok: true } });
  assert.equal(seen.url, 'https://api.example.test/repos/example-org/app/actions/runs');
  assert.equal(seen.init.headers.authorization, 'Bearer tok');
  assert.equal(seen.init.headers['x-github-api-version'], '2022-11-28');
});

test('no token means no authorization header; a non-JSON body gives null', async () => {
  let headers;
  const fetchImpl = async (_u, init) => {
    headers = init.headers;
    return { status: 502, json: async () => { throw new Error('not json'); } };
  };
  const res = await createHttp({ fetchImpl }).get('/x');
  assert.equal(headers.authorization, undefined);
  assert.deepEqual(res, { status: 502, json: null });
});

test('the API base comes from GITHUB_API_URL (GitHub Enterprise Server)', async () => {
  let url;
  const fetchImpl = async (u) => { url = u; return { status: 200, json: async () => ({}) }; };
  await createHttp({ env: { GITHUB_API_URL: 'https://ghes.example.test/api/v3/' }, fetchImpl }).get('/repos/example-org/app');
  assert.equal(url, 'https://ghes.example.test/api/v3/repos/example-org/app');
});

test('without GITHUB_API_URL the public API is used', async () => {
  let url;
  const fetchImpl = async (u) => { url = u; return { status: 200, json: async () => ({}) }; };
  await createHttp({ env: {}, fetchImpl }).get('/x');
  assert.equal(url, 'https://api.github.com/x');
});
