const { check } = require('../services/rateLimiter');
const { AppError } = require('../utils/errors');
const logger = require('../logger');

// Rate limits the management API itself (login brute force, abusive clients).
function platformLimit({ name, limit, windowMs = 60_000, key }) {
  return async (req, res, next) => {
    let r = null;
    try {
      r = await check(`plat:${name}:${key ? key(req) : req.ip}`, limit, windowMs);
    } catch (err) {
      logger.warn({ err: err.message }, 'platform rate limiter unavailable');
    }
    if (r) {
      res.setHeader('RateLimit-Limit', r.limit);
      res.setHeader('RateLimit-Remaining', r.remaining);
      res.setHeader('RateLimit-Reset', r.resetSeconds);
      if (!r.allowed) {
        return next(new AppError(429, 'rate_limited', 'Too many requests, slow down', undefined, { 'Retry-After': r.retryAfter }));
      }
    }
    return next();
  };
}

module.exports = { platformLimit };
