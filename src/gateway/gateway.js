const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { fetch, Agent } = require('undici');
const express = require('express');

const config = require('../config');
const logger = require('../logger');
const { query } = require('../db');
const cache = require('../services/cache');
const limiter = require('../services/rateLimiter');
const quota = require('../services/quota');
const requestLogger = require('../services/requestLogger');
const { KEY_RE, hashKey } = require('../utils/crypto');
const { assertHostLiteral, safeLookup } = require('../utils/ssrf');

const agent = new Agent({ connect: { lookup: safeLookup }, connections: 64, keepAliveTimeout: 10_000 });

const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host']);
const KEY_BASED_HEADERS = new Set(['x-api-key', 'accept-encoding']);
const RESPONSE_SKIP = new Set([...HOP, 'content-encoding', 'content-length', 'set-cookie']);

const resolveApi = (slug) =>
  cache.remember(cache.apiKey(slug), 30, async () => (await query('SELECT * FROM apis WHERE slug = $1', [slug])).rows[0] || null);
const resolveKey = (hash) =>
  cache.remember(cache.keyKey(hash), 30, async () => (await query('SELECT * FROM api_keys WHERE key_hash = $1', [hash])).rows[0] || null);

function extractKey(req) {
  const h = req.headers['x-api-key'];
  if (h) return String(h).trim();
  const auth = req.headers.authorization || '';
  if (/^Bearer ak_/i.test(auth)) return auth.slice(7).trim();
  return null;
}

// Wraps limiter calls so a Redis outage follows the configured fail-open / fail-closed policy.
async function guarded(fn, fallbackAllowed) {
  try { return await fn(); } catch (err) {
    logger.error({ err: err.message }, 'gateway limiter unavailable');
    return config.gatewayFailOpen ? null : fallbackAllowed;
  }
}

async function handle(req, res) {
  const started = process.hrtime.bigint();
  const requestId = (req.headers['x-request-id'] && String(req.headers['x-request-id']).slice(0, 100)) || crypto.randomUUID();
  res.setHeader('X-Request-Id', requestId);
  setCors(res);

  const slug = String(req.params.slug).toLowerCase();
  const qIdx = req.originalUrl.indexOf('?');
  const qs = qIdx >= 0 ? req.originalUrl.slice(qIdx) : '';
  const fullPath = qIdx >= 0 ? req.originalUrl.slice(0, qIdx) : req.originalUrl;
  const rawPath = fullPath.slice('/gateway/'.length + req.params.slug.length);

  let api = null;
  let key = null;
  let errorCode = null;
  let bytesOut = 0;
  let logged = false;

  const finish = (status) => {
    if (logged || !api) return;
    logged = true;
    requestLogger.push({
      apiId: api.id,
      keyId: key ? key.id : null,
      method: req.method,
      path: (rawPath || '/').slice(0, 500),
      statusCode: status,
      latencyMs: Number((process.hrtime.bigint() - started) / 1_000_000n),
      ip: req.ip,
      userAgent: (req.headers['user-agent'] || '').slice(0, 300),
      requestSize: Number(req.headers['content-length'] || 0),
      responseSize: bytesOut,
      error: errorCode,
      createdAt: new Date(),
    });
  };

  const reject = (status, code, message, headers = {}) => {
    errorCode = code;
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    res.status(status).json({ error: { code, message, requestId } });
    finish(status);
  };

  const authFail = async (message) => {
    const r = await guarded(() => limiter.check(`badkey:${req.ip}`, config.badKeyLimitPerMinute), null);
    if (r && !r.allowed) return reject(429, 'too_many_attempts', 'Too many failed authentication attempts', { 'Retry-After': r.retryAfter });
    return reject(401, 'invalid_api_key', message);
  };

  try {
    api = await resolveApi(slug);
    if (!api) return reject(404, 'api_not_found', 'API not found');
    if (api.status !== 'active') return reject(503, 'api_paused', 'This API is currently paused');

    const rawKey = extractKey(req);
    if (!rawKey) return authFail('Missing API key. Send it in the x-api-key header');
    if (!KEY_RE.test(rawKey)) return authFail('Invalid API key');
    const found = await resolveKey(hashKey(rawKey));
    if (!found || found.api_id !== api.id) return authFail('Invalid API key');
    key = found;
    if (key.revoked_at) return reject(401, 'key_revoked', 'This API key has been revoked');
    if (key.expires_at && new Date(key.expires_at) <= new Date()) return reject(401, 'key_expired', 'This API key has expired');

    // Rate limit (requests per minute)
    const rpm = key.rate_limit_per_minute ?? api.rate_limit_per_minute;
    const rl = await guarded(() => limiter.check(`key:${key.id}`, rpm), { allowed: false, limit: rpm, remaining: 0, resetSeconds: 5, retryAfter: 5, down: true });
    if (rl) {
      res.setHeader('X-RateLimit-Limit', rl.limit);
      res.setHeader('X-RateLimit-Remaining', rl.remaining);
      res.setHeader('X-RateLimit-Reset', rl.resetSeconds);
      if (rl.down) return reject(503, 'limiter_unavailable', 'Rate limiter unavailable, try again shortly', { 'Retry-After': 5 });
      if (!rl.allowed) return reject(429, 'rate_limit_exceeded', `Rate limit of ${rpm} requests per minute exceeded`, { 'Retry-After': rl.retryAfter });
    }

    // Usage quotas (daily / monthly)
    const dq = key.daily_quota ?? api.daily_quota;
    const mq = key.monthly_quota ?? api.monthly_quota;
    if (dq || mq) {
      const q = await guarded(() => quota.consume(key.id, dq, mq), { allowed: false, down: true });
      if (q) {
        if (q.down) return reject(503, 'limiter_unavailable', 'Quota service unavailable, try again shortly', { 'Retry-After': 5 });
        if (q.daily.limit) res.setHeader('X-Quota-Daily-Remaining', q.daily.remaining);
        if (q.monthly.limit) res.setHeader('X-Quota-Monthly-Remaining', q.monthly.remaining);
        if (!q.allowed) {
          return reject(429, 'quota_exceeded', `${q.exceeded === 'daily' ? 'Daily' : 'Monthly'} quota exceeded`,
            { 'Retry-After': q.retryAfter, 'X-Quota-Reset': q.resetAt.toISOString() });
        }
      }
    }

    // Build upstream request
    let decoded;
    try { decoded = decodeURIComponent(rawPath); } catch { return reject(400, 'bad_path', 'Malformed path'); }
    if (/(^|[\\/])\.\.([\\/]|$)/.test(decoded)) return reject(400, 'bad_path', 'Path traversal is not allowed');
    let target;
    try {
      target = new URL(api.upstream_url.replace(/\/+$/, '') + rawPath + qs);
      assertHostLiteral(target.hostname);
    } catch (err) {
      errorCode = 'upstream_blocked';
      requestLogger.logError({ apiId: api.id, keyId: key.id, source: 'gateway', message: err.message, statusCode: 502 });
      return reject(502, 'upstream_blocked', 'Upstream is not reachable');
    }

    const declared = Number(req.headers['content-length'] || 0);
    if (declared > config.gatewayMaxBodyBytes) return reject(413, 'payload_too_large', 'Request body too large');

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (HOP.has(k) || KEY_BASED_HEADERS.has(k)) continue;
      if (k === 'authorization' && /^Bearer ak_/i.test(String(v))) continue;
      headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    }
    headers.set('x-forwarded-for', [req.headers['x-forwarded-for'], req.socket.remoteAddress].filter(Boolean).join(', '));
    headers.set('x-forwarded-host', req.headers.host || '');
    headers.set('x-request-id', requestId);
    headers.set('x-gateway-key-id', key.id);

    const hasBody = !['GET', 'HEAD'].includes(req.method) && (declared > 0 || req.headers['transfer-encoding']);
    let body;
    if (hasBody) {
      let seen = 0;
      const guard = new Transform({
        transform(chunk, enc, cb) {
          seen += chunk.length;
          if (seen > config.gatewayMaxBodyBytes) return cb(new Error('body_too_large'));
          return cb(null, chunk);
        },
      });
      body = Readable.toWeb(req.pipe(guard));
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error('upstream_timeout')), api.timeout_ms);
    res.on('close', () => {
      clearTimeout(timeout);
      if (!res.writableEnded) controller.abort(new Error('client_closed'));
    });

    let upstream;
    try {
      upstream = await fetch(target, { method: req.method, headers, body, duplex: 'half', redirect: 'manual', signal: controller.signal, dispatcher: agent });
    } catch (err) {
      clearTimeout(timeout);
      const reason = controller.signal.reason && controller.signal.reason.message;
      const msg = (err.cause && err.cause.message) || err.message;
      if (reason === 'client_closed') { errorCode = 'client_closed'; return finish(499); }
      if (msg === 'body_too_large' || err.message === 'body_too_large') return reject(413, 'payload_too_large', 'Request body too large');
      const timedOut = reason === 'upstream_timeout';
      requestLogger.logError({
        apiId: api.id, keyId: key.id, source: 'gateway', message: timedOut ? 'Upstream timed out' : `Upstream request failed: ${msg}`,
        statusCode: timedOut ? 504 : 502, context: { method: req.method, path: rawPath, upstream: api.upstream_url, requestId },
      });
      return timedOut ? reject(504, 'upstream_timeout', 'Upstream did not respond in time') : reject(502, 'upstream_unreachable', 'Upstream is not reachable');
    }

    res.status(upstream.status);
    for (const [k, v] of upstream.headers) if (!RESPONSE_SKIP.has(k)) res.setHeader(k, v);
    const cookies = upstream.headers.getSetCookie ? upstream.headers.getSetCookie() : [];
    if (cookies.length) res.setHeader('Set-Cookie', cookies);

    if (upstream.status >= 500) {
      errorCode = 'upstream_error';
      requestLogger.logError({
        apiId: api.id, keyId: key.id, source: 'upstream', message: `Upstream responded with ${upstream.status}`,
        statusCode: upstream.status, context: { method: req.method, path: rawPath, requestId },
      });
    }

    if (!upstream.body) {
      clearTimeout(timeout);
      res.end();
      return finish(upstream.status);
    }
    const counter = new Transform({ transform(chunk, enc, cb) { bytesOut += chunk.length; cb(null, chunk); } });
    try {
      await pipeline(Readable.fromWeb(upstream.body), counter, res);
    } catch (err) {
      errorCode = errorCode || 'stream_error';
      logger.warn({ err: err.message, slug }, 'upstream stream interrupted');
    } finally {
      clearTimeout(timeout);
    }
    return finish(upstream.status);
  } catch (err) {
    logger.error({ err: err.message, stack: err.stack, slug }, 'gateway error');
    requestLogger.logError({ apiId: api && api.id, keyId: key && key.id, source: 'gateway', message: err.message, stack: err.stack, statusCode: 500 });
    if (res.headersSent) { res.destroy(); return finish(500); }
    return reject(500, 'gateway_error', 'Internal gateway error');
  }
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Retry-After');
}

const router = express.Router();
router.options(['/:slug', '/:slug/*'], (req, res) => {
  setCors(res);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'x-api-key, content-type, authorization');
  res.setHeader('Access-Control-Max-Age', '600');
  res.status(204).end();
});
router.all(['/:slug', '/:slug/*'], (req, res) => {
  handle(req, res).catch((err) => {
    logger.error({ err: err.message }, 'gateway fatal');
    if (!res.headersSent) res.status(500).json({ error: { code: 'gateway_error', message: 'Internal gateway error' } });
  });
});

module.exports = router;
