const redis = require('../redis');

// Sliding-window counter: weights the previous fixed window by how much of it still overlaps
// the sliding window. Atomic in Redis; rejected requests do not consume budget.
redis.defineCommand('slidingWindow', {
  numberOfKeys: 2,
  lua: `
    local window = tonumber(ARGV[1])
    local limit = tonumber(ARGV[2])
    local now = tonumber(ARGV[3])
    local curr = redis.call('INCR', KEYS[1])
    if curr == 1 then redis.call('PEXPIRE', KEYS[1], window * 2) end
    local prev = tonumber(redis.call('GET', KEYS[2]) or 0)
    local elapsed = (now % window) / window
    local est = prev * (1 - elapsed) + curr
    if est > limit then
      redis.call('DECR', KEYS[1])
      return {0, 0}
    end
    return {1, math.max(0, math.floor(limit - est))}
  `,
});

/**
 * @returns {{allowed:boolean, limit:number, remaining:number, resetSeconds:number, retryAfter:number}}
 */
async function check(id, limit, windowMs = 60_000, now = Date.now()) {
  const slot = Math.floor(now / windowMs);
  const [allowed, remaining] = await redis.slidingWindow(`rl:${id}:${slot}`, `rl:${id}:${slot - 1}`, windowMs, limit, now);
  const resetSeconds = Math.max(1, Math.ceil((windowMs - (now % windowMs)) / 1000));
  return { allowed: allowed === 1, limit, remaining, resetSeconds, retryAfter: resetSeconds };
}

module.exports = { check };
