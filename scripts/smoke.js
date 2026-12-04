// End-to-end smoke test against a running server.
//   BASE_URL=http://localhost:3000 node scripts/smoke.js
// Starts a tiny local upstream, so the server must run with ALLOW_PRIVATE_UPSTREAMS=true (local/docker-compose).
const http = require('http');
const assert = require('assert');

const BASE = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const UP_PORT = Number(process.env.UPSTREAM_PORT || 4010);
const UPSTREAM_HOST = process.env.UPSTREAM_HOST || 'localhost';

const upstream = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    if (req.url.includes('/boom')) { res.writeHead(500); return res.end('boom'); }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString(), hasApiKeyHeader: 'x-api-key' in req.headers }));
  });
});

async function j(path, { method = 'GET', body, token, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, data, headers: res.headers };
}
const step = (m) => console.log('✓', m);

(async () => {
  await new Promise((r) => upstream.listen(UP_PORT, r));
  const email = `smoke-${Date.now()}@example.com`;

  let r = await j('/api/v1/auth/register', { method: 'POST', body: { email, password: 'correct-horse-1', name: 'Smoke' } });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data)); step('register');
  const token = r.data.accessToken;

  r = await j('/api/v1/auth/login', { method: 'POST', body: { email, password: 'wrong-password' } });
  assert.strictEqual(r.status, 401); step('bad login rejected');

  r = await j('/api/v1/apis', { method: 'POST', token, body: { name: 'Smoke API', upstreamUrl: `http://${UPSTREAM_HOST}:${UP_PORT}/v1`, rateLimitPerMinute: 5, dailyQuota: 8 } });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data)); step('create api');
  const api = r.data;

  r = await j(`/api/v1/apis/${api.id}/keys`, { method: 'POST', token, body: { name: 'k1' } });
  assert.strictEqual(r.status, 201); const secret = r.data.secret; const keyId = r.data.key.id; step('create key');

  r = await j(`/gateway/${api.slug}/users?x=1`);
  assert.strictEqual(r.status, 401); step('gateway rejects missing key');

  r = await j(`/gateway/${api.slug}/users?x=1`, { headers: { 'x-api-key': secret } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.url, '/v1/users?x=1'); assert.strictEqual(r.data.hasApiKeyHeader, false);
  assert.strictEqual(r.headers.get('x-ratelimit-limit'), '5'); step('proxy GET with query, key stripped, rate headers');

  r = await j(`/gateway/${api.slug}/items`, { method: 'POST', body: { hello: 'world' }, headers: { 'x-api-key': secret } });
  assert.strictEqual(r.status, 200); assert.deepStrictEqual(JSON.parse(r.data.body), { hello: 'world' }); step('proxy POST body');

  r = await j(`/gateway/${api.slug}/boom`, { headers: { 'x-api-key': secret } });
  assert.strictEqual(r.status, 500); step('upstream 5xx passed through');

  const rawStatus = await new Promise((resolve, reject) => {
    const u = new URL(BASE);
    http.get({ host: u.hostname, port: u.port, path: `/gateway/${api.slug}/..%2fadmin`, headers: { 'x-api-key': secret } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.strictEqual(rawStatus, 400); step('path traversal blocked');

  // 4 requests so far consumed (the traversal one is rejected before quota? it is after quota) -> exhaust the 5/min limit
  const statuses = [];
  for (let i = 0; i < 4; i++) statuses.push((await j(`/gateway/${api.slug}/x`, { headers: { 'x-api-key': secret } })).status);
  assert.ok(statuses.includes(429), `expected a 429 in ${statuses}`); step('rate limit enforced: ' + statuses.join(','));

  r = await j(`/api/v1/keys/${keyId}/usage`, { token });
  assert.strictEqual(r.status, 200); assert.ok(r.data.daily.used >= 1); step('quota usage visible');

  await j(`/api/v1/apis/${api.id}/endpoints`, { method: 'POST', token, body: { method: 'GET', path: '/users/:id', summary: 'Get user', responses: { 200: { description: 'ok' } } } });
  r = await j(`/docs/${api.slug}/openapi.json`);
  assert.strictEqual(r.status, 200); assert.ok(r.data.paths['/users/{id}']); step('public openapi generated');

  await new Promise((res) => setTimeout(res, 2500)); // wait for batched log flush
  r = await j(`/api/v1/apis/${api.id}/stats?range=1h`, { token });
  assert.strictEqual(r.status, 200); assert.ok(r.data.summary.total >= 5); assert.ok(r.data.summary.rateLimited >= 1); step(`stats: ${JSON.stringify(r.data.summary)}`);
  r = await j(`/api/v1/apis/${api.id}/logs?status=4xx`, { token });
  assert.ok(r.data.data.length >= 1); step('logs filter');
  r = await j(`/api/v1/apis/${api.id}/errors`, { token });
  assert.ok(r.data.data.some((e) => e.source === 'upstream')); step('error logs');

  r = await j(`/api/v1/keys/${keyId}`, { method: 'DELETE', token });
  assert.strictEqual(r.status, 204);
  r = await j(`/gateway/${api.slug}/users`, { headers: { 'x-api-key': secret } });
  assert.strictEqual(r.status, 401); step('revoked key rejected');

  r = await j('/api/v1/apis', { method: 'POST', token, body: { name: 'Bad', upstreamUrl: 'http://169.254.169.254/latest' } });
  console.log(`  (private upstream -> ${r.status}${process.env.EXPECT_SSRF_BLOCK ? '' : ', only blocked when ALLOW_PRIVATE_UPSTREAMS=false'})`);
  if (process.env.EXPECT_SSRF_BLOCK) assert.strictEqual(r.status, 400);

  console.log('\nAll smoke checks passed');
  upstream.close(); process.exit(0);
})().catch((e) => { console.error('FAILED:', e); process.exit(1); });
