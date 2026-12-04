const redis = require('../redis');

redis.defineCommand('consumeQuota', {
  numberOfKeys: 2,
  lua: `
    local dl = tonumber(ARGV[1]); local ml = tonumber(ARGV[2])
    local d = tonumber(redis.call('GET', KEYS[1]) or 0)
    local m = tonumber(redis.call('GET', KEYS[2]) or 0)
    if dl > 0 and d >= dl then return {0, 1, d, m} end
    if ml > 0 and m >= ml then return {0, 2, d, m} end
    d = redis.call('INCR', KEYS[1]); if d == 1 then redis.call('EXPIRE', KEYS[1], ARGV[3]) end
    m = redis.call('INCR', KEYS[2]); if m == 1 then redis.call('EXPIRE', KEYS[2], ARGV[4]) end
    return {1, 0, d, m}
  `,
});

const pad = (n) => String(n).padStart(2, '0');
const dayId = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
const monthId = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}`;
const nextDay = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
const nextMonth = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));

function keys(keyId, now = new Date()) {
  return { d: `q:d:${keyId}:${dayId(now)}`, m: `q:m:${keyId}:${monthId(now)}`, dailyReset: nextDay(now), monthlyReset: nextMonth(now) };
}

/** Atomically checks both quotas and consumes one unit if allowed. Limits of 0/null = unlimited. */
async function consume(keyId, dailyLimit, monthlyLimit, now = new Date()) {
  const k = keys(keyId, now);
  const [allowed, which, daily, monthly] = await redis.consumeQuota(
    k.d, k.m, dailyLimit || 0, monthlyLimit || 0,
    Math.ceil((k.dailyReset - now) / 1000) + 3600,
    Math.ceil((k.monthlyReset - now) / 1000) + 86400,
  );
  const exceeded = which === 1 ? 'daily' : which === 2 ? 'monthly' : null;
  const resetAt = exceeded === 'monthly' ? k.monthlyReset : k.dailyReset;
  return {
    allowed: allowed === 1,
    exceeded,
    daily: { used: daily, limit: dailyLimit || null, remaining: dailyLimit ? Math.max(0, dailyLimit - daily) : null, resetAt: k.dailyReset },
    monthly: { used: monthly, limit: monthlyLimit || null, remaining: monthlyLimit ? Math.max(0, monthlyLimit - monthly) : null, resetAt: k.monthlyReset },
    retryAfter: Math.max(1, Math.ceil((resetAt - now) / 1000)),
    resetAt,
  };
}

async function usage(keyId, now = new Date()) {
  const k = keys(keyId, now);
  const [d, m] = await redis.mget(k.d, k.m);
  return { daily: { used: Number(d || 0), resetAt: k.dailyReset }, monthly: { used: Number(m || 0), resetAt: k.monthlyReset } };
}

module.exports = { consume, usage };
