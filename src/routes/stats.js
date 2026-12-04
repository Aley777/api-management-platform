const express = require('express');
const { z } = require('zod');
const { query } = require('../db');
const { validate, idParams } = require('../middleware/validate');
const asyncHandler = require('../utils/asyncHandler');
const { ownedApi } = require('./apis');

const router = express.Router();

const RANGES = {
  '1h': { interval: '1 hour', bucket: 'minute' },
  '24h': { interval: '24 hours', bucket: 'hour' },
  '7d': { interval: '7 days', bucket: 'hour' },
  '30d': { interval: '30 days', bucket: 'day' },
};
const rangeSchema = z.object({ range: z.enum(['1h', '24h', '7d', '30d']).default('24h') });

router.get('/apis/:id/stats', validate(idParams, 'params'), validate(rangeSchema, 'query'), asyncHandler(async (req, res) => {
  const api = await ownedApi(req.valid.params.id, req.user.id);
  const { range } = req.valid.query;
  const { interval, bucket } = RANGES[range];
  const where = 'api_id = $1 AND created_at >= now() - $2::interval';

  const [summary, series, endpoints, statuses, keys] = await Promise.all([
    query(`SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE status_code < 400)::int AS success,
                  count(*) FILTER (WHERE status_code BETWEEN 400 AND 499)::int AS client_errors,
                  count(*) FILTER (WHERE status_code >= 500)::int AS server_errors,
                  count(*) FILTER (WHERE status_code = 429)::int AS rate_limited,
                  COALESCE(round(avg(latency_ms)), 0)::int AS avg_latency,
                  COALESCE(round(percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms))::int, 0) AS p95_latency
           FROM request_logs WHERE ${where}`, [api.id, interval]),
    query(`SELECT gs.t AS bucket, COALESCE(c.requests, 0)::int AS requests, COALESCE(c.errors, 0)::int AS errors,
                  COALESCE(c.avg_latency, 0)::int AS avg_latency
           FROM generate_series(date_trunc($3::text, now() - $2::interval), date_trunc($3::text, now()), ('1 ' || $3::text)::interval) AS gs(t)
           LEFT JOIN (
             SELECT date_trunc($3::text, created_at) AS t, count(*) AS requests,
                    count(*) FILTER (WHERE status_code >= 400) AS errors, round(avg(latency_ms)) AS avg_latency
             FROM request_logs WHERE ${where} GROUP BY 1
           ) c ON c.t = gs.t ORDER BY gs.t`, [api.id, interval, bucket]),
    query(`SELECT method, path, count(*)::int AS requests, count(*) FILTER (WHERE status_code >= 400)::int AS errors,
                  round(avg(latency_ms))::int AS avg_latency
           FROM request_logs WHERE ${where} GROUP BY method, path ORDER BY requests DESC LIMIT 10`, [api.id, interval]),
    query(`SELECT status_code, count(*)::int AS count FROM request_logs WHERE ${where} GROUP BY 1 ORDER BY 1`, [api.id, interval]),
    query(`SELECT k.id, k.name, k.key_prefix, count(*)::int AS requests
           FROM request_logs l JOIN api_keys k ON k.id = l.key_id
           WHERE l.api_id = $1 AND l.created_at >= now() - $2::interval GROUP BY k.id ORDER BY requests DESC LIMIT 10`, [api.id, interval]),
  ]);

  const s = summary.rows[0];
  res.json({
    range, bucket,
    summary: {
      total: s.total, success: s.success, clientErrors: s.client_errors, serverErrors: s.server_errors, rateLimited: s.rate_limited,
      errorRate: s.total ? Number(((s.client_errors + s.server_errors) / s.total).toFixed(4)) : 0,
      avgLatencyMs: s.avg_latency, p95LatencyMs: s.p95_latency,
    },
    timeseries: series.rows.map((r) => ({ bucket: r.bucket, requests: r.requests, errors: r.errors, avgLatencyMs: r.avg_latency })),
    topEndpoints: endpoints.rows.map((r) => ({ method: r.method, path: r.path, requests: r.requests, errors: r.errors, avgLatencyMs: r.avg_latency })),
    statusCodes: statuses.rows.map((r) => ({ statusCode: r.status_code, count: r.count })),
    topKeys: keys.rows.map((r) => ({ id: r.id, name: r.name, prefix: `ak_${r.key_prefix}_`, requests: r.requests })),
  });
}));

router.get('/stats/overview', validate(rangeSchema, 'query'), asyncHandler(async (req, res) => {
  const { interval } = RANGES[req.valid.query.range];
  const { rows } = await query(
    `SELECT a.id, a.name, a.slug, a.status, count(l.id)::int AS requests,
            count(l.id) FILTER (WHERE l.status_code >= 400)::int AS errors,
            COALESCE(round(avg(l.latency_ms)), 0)::int AS avg_latency
     FROM apis a LEFT JOIN request_logs l ON l.api_id = a.id AND l.created_at >= now() - $2::interval
     WHERE a.owner_id = $1 GROUP BY a.id ORDER BY requests DESC, a.name`, [req.user.id, interval]);
  const totals = rows.reduce((t, r) => ({ requests: t.requests + r.requests, errors: t.errors + r.errors }), { requests: 0, errors: 0 });
  res.json({
    range: req.valid.query.range,
    totals: { apis: rows.length, ...totals, errorRate: totals.requests ? Number((totals.errors / totals.requests).toFixed(4)) : 0 },
    apis: rows.map((r) => ({ id: r.id, name: r.name, slug: r.slug, status: r.status, requests: r.requests, errors: r.errors, avgLatencyMs: r.avg_latency })),
  });
}));

module.exports = router;
