const express = require('express');
const { z } = require('zod');
const { query } = require('../db');
const { validate, idParams } = require('../middleware/validate');
const asyncHandler = require('../utils/asyncHandler');
const { ownedApi } = require('./apis');

const router = express.Router();

const logsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().regex(/^\d{1,19}$/).optional(),
  status: z.string().regex(/^([1-5]xx|[1-5]\d\d)$/).optional(),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']).optional(),
  keyId: z.string().uuid().optional(),
  path: z.string().max(200).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});
const errorsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().regex(/^\d{1,19}$/).optional(),
  source: z.enum(['gateway', 'upstream', 'platform']).optional(),
});

router.get('/apis/:id/logs', validate(idParams, 'params'), validate(logsQuery, 'query'), asyncHandler(async (req, res) => {
  const api = await ownedApi(req.valid.params.id, req.user.id);
  const q = req.valid.query;
  const where = ['api_id = $1'];
  const params = [api.id];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (q.cursor) add('id < ?::bigint', q.cursor);
  if (q.method) add('method = ?', q.method);
  if (q.keyId) add('key_id = ?', q.keyId);
  if (q.from) add('created_at >= ?', q.from);
  if (q.to) add('created_at <= ?', q.to);
  if (q.path) add("path ILIKE '%' || ? || '%'", q.path.replace(/[\\%_]/g, '\\$&'));
  if (q.status) {
    if (q.status.endsWith('xx')) { const c = Number(q.status[0]) * 100; where.push(`status_code BETWEEN ${c} AND ${c + 99}`); }
    else add('status_code = ?', Number(q.status));
  }
  params.push(q.limit + 1);
  const { rows } = await query(
    `SELECT l.id, l.method, l.path, l.status_code, l.latency_ms, l.ip, l.user_agent, l.request_size, l.response_size, l.error, l.created_at,
            l.key_id, k.name AS key_name
     FROM (SELECT * FROM request_logs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT $${params.length}) l
     LEFT JOIN api_keys k ON k.id = l.key_id ORDER BY l.id DESC`, params);
  const hasMore = rows.length > q.limit;
  const page = hasMore ? rows.slice(0, q.limit) : rows;
  res.json({
    data: page.map((r) => ({
      id: r.id, method: r.method, path: r.path, statusCode: r.status_code, latencyMs: r.latency_ms, ip: r.ip, userAgent: r.user_agent,
      requestSize: r.request_size, responseSize: r.response_size, error: r.error, keyId: r.key_id, keyName: r.key_name, createdAt: r.created_at,
    })),
    nextCursor: hasMore ? page[page.length - 1].id : null,
  });
}));

router.get('/apis/:id/errors', validate(idParams, 'params'), validate(errorsQuery, 'query'), asyncHandler(async (req, res) => {
  const api = await ownedApi(req.valid.params.id, req.user.id);
  const q = req.valid.query;
  const where = ['api_id = $1'];
  const params = [api.id];
  if (q.cursor) { params.push(q.cursor); where.push(`id < $${params.length}::bigint`); }
  if (q.source) { params.push(q.source); where.push(`source = $${params.length}`); }
  params.push(q.limit + 1);
  const { rows } = await query(
    `SELECT id, key_id, source, message, stack, status_code, context, created_at FROM error_logs
     WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT $${params.length}`, params);
  const hasMore = rows.length > q.limit;
  const page = hasMore ? rows.slice(0, q.limit) : rows;
  res.json({
    data: page.map((r) => ({
      id: r.id, keyId: r.key_id, source: r.source, message: r.message, stack: r.stack, statusCode: r.status_code, context: r.context, createdAt: r.created_at,
    })),
    nextCursor: hasMore ? page[page.length - 1].id : null,
  });
}));

module.exports = router;
