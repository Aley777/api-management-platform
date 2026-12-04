const redis = require('../redis');

// Small read-through cache on Redis. Failures never break the request path.
async function remember(key, ttlSeconds, loader) {
  try {
    const hit = await redis.get(key);
    if (hit !== null) return hit === '__null__' ? null : JSON.parse(hit);
  } catch { /* fall through to loader */ }
  const value = await loader();
  try {
    await redis.set(key, value == null ? '__null__' : JSON.stringify(value), 'EX', value == null ? 10 : ttlSeconds);
  } catch { /* ignore */ }
  return value;
}

async function invalidate(...keys) {
  const list = keys.filter(Boolean);
  if (!list.length) return;
  try { await redis.del(...list); } catch { /* ignore */ }
}

module.exports = { remember, invalidate, apiKey: (slug) => `cache:api:${slug}`, keyKey: (hash) => `cache:key:${hash}` };
