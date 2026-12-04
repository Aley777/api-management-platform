const crypto = require('crypto');
const express = require('express');
const { z } = require('zod');
const config = require('../config');
const { query } = require('../db');
const cache = require('../services/cache');
const { validate, idParams, endpointParams } = require('../middleware/validate');
const asyncHandler = require('../utils/asyncHandler');
const { AppError } = require('../utils/errors');
const { slugify, SLUG_RE } = require('../utils/slug');
const { validateUpstream } = require('../utils/ssrf');
const { buildSet } = require('../utils/sql');
const { buildApiSpec } = require('../docs/openapiBuilder');

const router = express.Router();

const quotaField = z.number().int().min(1).max(2_000_000_000).nullable();
const baseApi = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(1000).default(''),
  version: z.string().trim().min(1).max(30).default('1.0.0'),
  upstreamUrl: z.string().trim().max(500),
  rateLimitPerMinute: z.number().int().min(1).max(1_000_000).default(60),
  dailyQuota: quotaField.default(null),
  monthlyQuota: quotaField.default(null),
  timeoutMs: z.number().int().min(500).max(60_000).default(15_000),
  isDocsPublic: z.boolean().default(true),
  status: z.enum(['active', 'paused']).default('active'),
});
const createSchema = baseApi.extend({ slug: z.string().regex(SLUG_RE, 'Slug must be 3-40 chars: a-z, 0-9 and hyphens').optional() });
const updateSchema = baseApi.partial().strict();

const paramSchema = z.object({
  name: z.string().trim().min(1).max(60),
  in: z.enum(['query', 'header', 'path']),
  required: z.boolean().default(false),
  description: z.string().max(500).default(''),
  type: z.enum(['string', 'number', 'integer', 'boolean']).default('string'),
});
const jsonObject = z.record(z.any()).refine((v) => JSON.stringify(v).length < 20_000, 'Schema is too large');
const endpointSchema = z.object({
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']),
  path: z.string().trim().max(300).regex(/^\/[A-Za-z0-9\-._~/{}:%]*$/, 'Path must start with / and contain only URL-safe characters'),
  summary: z.string().trim().max(200).default(''),
  description: z.string().trim().max(5000).default(''),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
  parameters: z.array(paramSchema).max(50).default([]),
  requestBody: jsonObject.nullable().default(null),
  responses: z.record(z.string().regex(/^[1-5][0-9]{2}$/), z.object({ description: z.string().max(500).default(''), schema: jsonObject.nullable().optional() })).default({}),
});

const serializeApi = (r) => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  description: r.description,
  version: r.version,
  upstreamUrl: r.upstream_url,
  status: r.status,
  rateLimitPerMinute: r.rate_limit_per_minute,
  dailyQuota: r.daily_quota,
  monthlyQuota: r.monthly_quota,
  timeoutMs: r.timeout_ms,
  isDocsPublic: r.is_docs_public,
  gatewayUrl: `${config.publicUrl}/gateway/${r.slug}`,
  docsUrl: r.is_docs_public ? `${config.publicUrl}/docs/${r.slug}` : null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  ...(r.key_count !== undefined ? { keyCount: Number(r.key_count) } : {}),
});

const serializeEndpoint = (r) => ({
  id: r.id, method: r.method, path: r.path, summary: r.summary, description: r.description,
  tags: r.tags, parameters: r.parameters, requestBody: r.request_body, responses: r.responses, createdAt: r.created_at,
});

async function ownedApi(id, userId) {
  const { rows: [api] } = await query('SELECT * FROM apis WHERE id = $1 AND owner_id = $2', [id, userId]);
  if (!api) throw new AppError(404, 'api_not_found', 'API not found');
  return api;
}

router.get('/apis', asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT a.*, (SELECT count(*) FROM api_keys k WHERE k.api_id = a.id AND k.revoked_at IS NULL) AS key_count
     FROM apis a WHERE a.owner_id = $1 ORDER BY a.created_at DESC`, [req.user.id]);
  res.json({ data: rows.map(serializeApi) });
}));

router.post('/apis', validate(createSchema), asyncHandler(async (req, res) => {
  const b = req.valid.body;
  const { rows: [{ count }] } = await query('SELECT count(*) FROM apis WHERE owner_id = $1', [req.user.id]);
  if (Number(count) >= config.maxApisPerUser) throw new AppError(403, 'api_limit_reached', `You can create up to ${config.maxApisPerUser} APIs`);
  const upstream = await validateUpstream(b.upstreamUrl);

  const base = b.slug || slugify(b.name);
  for (let attempt = 0; attempt < 6; attempt++) {
    const slug = attempt === 0 ? base : `${base.slice(0, 35)}-${crypto.randomBytes(2).toString('hex')}`;
    try {
      const { rows: [row] } = await query(
        `INSERT INTO apis (owner_id, name, slug, description, version, upstream_url, status, rate_limit_per_minute,
                           daily_quota, monthly_quota, timeout_ms, is_docs_public)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [req.user.id, b.name, slug, b.description, b.version, upstream, b.status, b.rateLimitPerMinute,
          b.dailyQuota, b.monthlyQuota, b.timeoutMs, b.isDocsPublic]);
      await cache.invalidate(cache.apiKey(slug));
      return res.status(201).json(serializeApi(row));
    } catch (err) {
      if (err.code !== '23505') throw err;
      if (b.slug) throw new AppError(409, 'slug_taken', 'This slug is already in use');
    }
  }
  throw new AppError(409, 'slug_taken', 'Could not generate a unique slug, please provide one');
}));

router.get('/apis/:id', validate(idParams, 'params'), asyncHandler(async (req, res) => {
  res.json(serializeApi(await ownedApi(req.valid.params.id, req.user.id)));
}));

router.patch('/apis/:id', validate(idParams, 'params'), validate(updateSchema), asyncHandler(async (req, res) => {
  const api = await ownedApi(req.valid.params.id, req.user.id);
  const b = req.valid.body;
  const upstream = b.upstreamUrl !== undefined ? await validateUpstream(b.upstreamUrl) : undefined;
  const { sql, values } = buildSet({
    name: b.name, description: b.description, version: b.version, upstream_url: upstream, status: b.status,
    rate_limit_per_minute: b.rateLimitPerMinute, daily_quota: b.dailyQuota, monthly_quota: b.monthlyQuota,
    timeout_ms: b.timeoutMs, is_docs_public: b.isDocsPublic,
  });
  if (!sql) return res.json(serializeApi(api));
  const { rows: [row] } = await query(`UPDATE apis SET ${sql}, updated_at = now() WHERE id = $${values.length + 1} RETURNING *`, [...values, api.id]);
  await cache.invalidate(cache.apiKey(api.slug));
  return res.json(serializeApi(row));
}));

router.delete('/apis/:id', validate(idParams, 'params'), asyncHandler(async (req, res) => {
  const api = await ownedApi(req.valid.params.id, req.user.id);
  const { rows: keys } = await query('SELECT key_hash FROM api_keys WHERE api_id = $1', [api.id]);
  await query('DELETE FROM apis WHERE id = $1', [api.id]);
  await cache.invalidate(cache.apiKey(api.slug), ...keys.map((k) => cache.keyKey(k.key_hash)));
  res.status(204).end();
}));

// ---- Endpoint documentation -------------------------------------------------

router.get('/apis/:id/endpoints', validate(idParams, 'params'), asyncHandler(async (req, res) => {
  const api = await ownedApi(req.valid.params.id, req.user.id);
  const { rows } = await query('SELECT * FROM api_endpoints WHERE api_id = $1 ORDER BY path, method', [api.id]);
  res.json({ data: rows.map(serializeEndpoint) });
}));

const endpointValues = (b) => [
  b.method, b.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}'), b.summary, b.description, b.tags,
  JSON.stringify(b.parameters), b.requestBody ? JSON.stringify(b.requestBody) : null, JSON.stringify(b.responses),
];

router.post('/apis/:id/endpoints', validate(idParams, 'params'), validate(endpointSchema), asyncHandler(async (req, res) => {
  const api = await ownedApi(req.valid.params.id, req.user.id);
  const { rows: [{ count }] } = await query('SELECT count(*) FROM api_endpoints WHERE api_id = $1', [api.id]);
  if (Number(count) >= 200) throw new AppError(403, 'endpoint_limit_reached', 'An API can document up to 200 endpoints');
  try {
    const { rows: [row] } = await query(
      `INSERT INTO api_endpoints (api_id, method, path, summary, description, tags, parameters, request_body, responses)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb) RETURNING *`, [api.id, ...endpointValues(req.valid.body)]);
    res.status(201).json(serializeEndpoint(row));
  } catch (err) {
    if (err.code === '23505') throw new AppError(409, 'endpoint_exists', 'This method and path are already documented');
    throw err;
  }
}));

router.put('/apis/:id/endpoints/:endpointId', validate(endpointParams, 'params'), validate(endpointSchema), asyncHandler(async (req, res) => {
  const api = await ownedApi(req.valid.params.id, req.user.id);
  try {
    const { rows: [row] } = await query(
      `UPDATE api_endpoints SET method=$3, path=$4, summary=$5, description=$6, tags=$7, parameters=$8::jsonb,
              request_body=$9::jsonb, responses=$10::jsonb
       WHERE id = $1 AND api_id = $2 RETURNING *`, [req.valid.params.endpointId, api.id, ...endpointValues(req.valid.body)]);
    if (!row) throw new AppError(404, 'endpoint_not_found', 'Endpoint not found');
    res.json(serializeEndpoint(row));
  } catch (err) {
    if (err.code === '23505') throw new AppError(409, 'endpoint_exists', 'This method and path are already documented');
    throw err;
  }
}));

router.delete('/apis/:id/endpoints/:endpointId', validate(endpointParams, 'params'), asyncHandler(async (req, res) => {
  const api = await ownedApi(req.valid.params.id, req.user.id);
  const { rowCount } = await query('DELETE FROM api_endpoints WHERE id = $1 AND api_id = $2', [req.valid.params.endpointId, api.id]);
  if (!rowCount) throw new AppError(404, 'endpoint_not_found', 'Endpoint not found');
  res.status(204).end();
}));

router.get('/apis/:id/openapi.json', validate(idParams, 'params'), asyncHandler(async (req, res) => {
  const api = await ownedApi(req.valid.params.id, req.user.id);
  const { rows } = await query('SELECT * FROM api_endpoints WHERE api_id = $1 ORDER BY path, method', [api.id]);
  res.json(buildApiSpec({ api, endpoints: rows, publicUrl: config.publicUrl }));
}));

module.exports = router;
module.exports.ownedApi = ownedApi;
