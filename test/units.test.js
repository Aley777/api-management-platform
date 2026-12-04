const test = require('node:test');
const assert = require('node:assert');
const { generateApiKey, hashKey, KEY_RE } = require('../src/utils/crypto');
const { slugify, SLUG_RE } = require('../src/utils/slug');
const { isPrivateIp } = require('../src/utils/ssrf');
const { buildApiSpec } = require('../src/docs/openapiBuilder');
const { buildSet } = require('../src/utils/sql');

test('api keys have the expected format and hash deterministically', () => {
  const { key, prefix, hash } = generateApiKey();
  assert.match(key, KEY_RE);
  assert.ok(key.startsWith(`ak_${prefix}_`));
  assert.strictEqual(hash, hashKey(key));
  assert.notStrictEqual(generateApiKey().key, key);
});

test('slugify handles Turkish characters and short input', () => {
  assert.strictEqual(slugify('Ödeme Servisi İçin API'), 'odeme-servisi-icin-api');
  assert.strictEqual(slugify('!!'), 'api');
  assert.match(slugify('Hızlı Şehir Ğ'), SLUG_RE);
});

test('ssrf guard flags private and loopback addresses', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) {
    assert.strictEqual(isPrivateIp(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.strictEqual(isPrivateIp(ip), false, ip);
});

test('openapi builder generates paths, path params and standard errors', () => {
  const spec = buildApiSpec({
    api: { name: 'Pets', slug: 'pets', version: '2.0.0', description: 'Pet API', rate_limit_per_minute: 30, daily_quota: 1000, monthly_quota: null },
    endpoints: [
      { method: 'GET', path: '/pets/{id}', summary: 'Get pet', description: '', tags: [], parameters: [], request_body: null, responses: { 200: { description: 'ok' } } },
      { method: 'POST', path: '/pets', summary: 'Create', description: '', tags: ['pets'], parameters: [], request_body: { type: 'object' }, responses: {} },
    ],
    publicUrl: 'https://x.test',
  });
  assert.strictEqual(spec.servers[0].url, 'https://x.test/gateway/pets');
  assert.strictEqual(spec.paths['/pets/{id}'].get.parameters[0].name, 'id');
  assert.ok(spec.paths['/pets'].post.requestBody);
  assert.ok(spec.paths['/pets'].post.responses['429']);
  assert.match(spec.info.description, /30 requests per minute/);
});

test('buildSet skips undefined values', () => {
  const { sql, values } = buildSet({ a: 1, b: undefined, c: null }, 1);
  assert.strictEqual(sql, 'a = $2, c = $3');
  assert.deepStrictEqual(values, [1, null]);
});
