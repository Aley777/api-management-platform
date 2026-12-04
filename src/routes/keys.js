const express = require('express');
const { z } = require('zod');
const config = require('../config');
const { query } = require('../db');
const cache = require('../services/cache');
const quota = require('../services/quota');
const { validate, idParams, keyParams } = require('../middleware/validate');
const asyncHandler = require('../utils/asyncHandler');
const { AppError } = require('../utils/errors');
const { generateApiKey } = require('../utils/crypto');
const { buildSet } = require('../utils/sql');
const { ownedApi } = require('./apis');

const router = express.Router();

const limit = z.number().int().min(1).max(2_000_000_000).nullable();
const createSchema = z.object({
  name: z.string().trim().min(1).max(80),
  rateLimitPerMinute: limit.default(null),
  dailyQuota: limit.default(null),
  monthlyQuota: limit.default(null),
  expiresAt: z.string().datetime().nullable().default(null).refine((v) => !v || new Date(v) > new Date(), 'expiresAt must be in the future'),
});
const updateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  rateLimitPerMinute: limit,
  dailyQuota: limit,
  monthlyQuota: limit,
  expiresAt: z.string().datetime().nullable(),
}).partial().strict();

function serializeKey(r) {
  const status = r.revoked_at ? 'revoked' : r.expires_at && new Date(r.expires_at) <= new Date() ? 'expired' : 'active';
  return {
    id: r.id, apiId: r.api_id, name: r.name, prefix: `ak_${r.key_prefix}_`, status,
    rateLimitPerMinute: r.rate_limit_per_minute, dailyQuota: r.daily_quota, monthlyQuota: r.monthly_quota,
    expiresAt: r.expires_at, revokedAt: r.revoked_at, lastUsedAt: r.last_used_at, createdAt: r.created_at,
  };
}

async function ownedKey(keyId, userId) {
  const { rows: [k] } = await query('SELECT * FROM api_keys WHERE id = $1 AND owner_id = $2', [keyId, userId]);
  if (!k) throw new AppError(404, 'key_not_found', 'API key not found');
  return k;
}

async function createKey(api, userId, b) {
  const { rows: [{ count }] } = await query('SELECT count(*) FROM api_keys WHERE api_id = $1 AND revoked_at IS NULL', [api.id]);
  if (Number(count) >= config.maxKeysPerApi) throw new AppError(403, 'key_limit_reached', `An API can have up to ${config.maxKeysPerApi} active keys`);
  const { key, prefix, hash } = generateApiKey();
  const { rows: [row] } = await query(
    `INSERT INTO api_keys (api_id, owner_id, name, key_prefix, key_hash, rate_limit_per_minute, daily_quota, monthly_quota, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [api.id, userId, b.name, prefix, hash, b.rateLimitPerMinute, b.dailyQuota, b.monthlyQuota, b.expiresAt]);
  return { key: serializeKey(row), secret: key };
}

router.get('/apis/:id/keys', validate(idParams, 'params'), asyncHandler(async (req, res) => {
  const api = await ownedApi(req.valid.params.id, req.user.id);
  const { rows } = await query('SELECT * FROM api_keys WHERE api_id = $1 ORDER BY created_at DESC', [api.id]);
  res.json({ data: rows.map(serializeKey) });
}));

router.post('/apis/:id/keys', validate(idParams, 'params'), validate(createSchema), asyncHandler(async (req, res) => {
  const api = await ownedApi(req.valid.params.id, req.user.id);
  const created = await createKey(api, req.user.id, req.valid.body);
  res.status(201).json({ ...created, notice: 'Store this secret now. It will not be shown again.' });
}));

router.patch('/keys/:keyId', validate(keyParams, 'params'), validate(updateSchema), asyncHandler(async (req, res) => {
  const k = await ownedKey(req.valid.params.keyId, req.user.id);
  const b = req.valid.body;
  const { sql, values } = buildSet({
    name: b.name, rate_limit_per_minute: b.rateLimitPerMinute, daily_quota: b.dailyQuota, monthly_quota: b.monthlyQuota, expires_at: b.expiresAt,
  });
  if (!sql) return res.json(serializeKey(k));
  const { rows: [row] } = await query(`UPDATE api_keys SET ${sql} WHERE id = $${values.length + 1} RETURNING *`, [...values, k.id]);
  await cache.invalidate(cache.keyKey(k.key_hash));
  return res.json(serializeKey(row));
}));

router.delete('/keys/:keyId', validate(keyParams, 'params'), asyncHandler(async (req, res) => {
  const k = await ownedKey(req.valid.params.keyId, req.user.id);
  await query('UPDATE api_keys SET revoked_at = COALESCE(revoked_at, now()) WHERE id = $1', [k.id]);
  await cache.invalidate(cache.keyKey(k.key_hash));
  res.status(204).end();
}));

// Creates a replacement key with the same limits and revokes the old one.
router.post('/keys/:keyId/rotate', validate(keyParams, 'params'), asyncHandler(async (req, res) => {
  const k = await ownedKey(req.valid.params.keyId, req.user.id);
  if (k.revoked_at) throw new AppError(409, 'key_revoked', 'Revoked keys cannot be rotated');
  const { rows: [api] } = await query('SELECT * FROM apis WHERE id = $1', [k.api_id]);
  await query('UPDATE api_keys SET revoked_at = now() WHERE id = $1', [k.id]);
  await cache.invalidate(cache.keyKey(k.key_hash));
  const created = await createKey(api, req.user.id, {
    name: k.name, rateLimitPerMinute: k.rate_limit_per_minute, dailyQuota: k.daily_quota, monthlyQuota: k.monthly_quota, expiresAt: k.expires_at,
  });
  res.status(201).json({ ...created, notice: 'The previous key has been revoked. Store this secret now.' });
}));

router.get('/keys/:keyId/usage', validate(keyParams, 'params'), asyncHandler(async (req, res) => {
  const k = await ownedKey(req.valid.params.keyId, req.user.id);
  const { rows: [api] } = await query('SELECT * FROM apis WHERE id = $1', [k.api_id]);
  const u = await quota.usage(k.id);
  const dl = k.daily_quota ?? api.daily_quota;
  const ml = k.monthly_quota ?? api.monthly_quota;
  res.json({
    rateLimitPerMinute: k.rate_limit_per_minute ?? api.rate_limit_per_minute,
    daily: { ...u.daily, limit: dl, remaining: dl ? Math.max(0, dl - u.daily.used) : null },
    monthly: { ...u.monthly, limit: ml, remaining: ml ? Math.max(0, ml - u.monthly.used) : null },
  });
}));

module.exports = router;
