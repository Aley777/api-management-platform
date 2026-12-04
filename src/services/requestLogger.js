const { pool } = require('../db');
const logger = require('../logger');

const BATCH = 200;
const MAX_BUFFER = 20_000;
let buffer = [];
const lastUsed = new Map();
let timer = null;
let flushing = false;
let dropped = 0;

const INSERT = `
  INSERT INTO request_logs (api_id, key_id, method, path, status_code, latency_ms, ip, user_agent, request_size, response_size, error, created_at)
  SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::int[], $6::int[], $7::text[], $8::text[], $9::int[], $10::int[], $11::text[], $12::timestamptz[])`;

/** Request logs are buffered in memory and written in batches so the hot path never waits on Postgres. */
function push(e) {
  if (buffer.length >= MAX_BUFFER) { buffer.shift(); dropped++; }
  buffer.push(e);
  if (e.keyId) lastUsed.set(e.keyId, e.createdAt);
  if (buffer.length >= BATCH) flush().catch(() => {});
}

async function flush() {
  if (flushing) return;
  if (!buffer.length && !lastUsed.size) return;
  flushing = true;
  const batch = buffer.splice(0, 1000);
  const used = [...lastUsed.entries()];
  lastUsed.clear();
  let ok = true;
  try {
    if (batch.length) {
      const col = (f) => batch.map(f);
      await pool.query(INSERT, [
        col((e) => e.apiId), col((e) => e.keyId), col((e) => e.method), col((e) => e.path),
        col((e) => e.statusCode), col((e) => e.latencyMs), col((e) => e.ip), col((e) => e.userAgent),
        col((e) => e.requestSize), col((e) => e.responseSize), col((e) => e.error), col((e) => e.createdAt),
      ]);
    }
    if (used.length) {
      await pool.query(
        `UPDATE api_keys SET last_used_at = v.t FROM unnest($1::uuid[], $2::timestamptz[]) AS v(id, t)
         WHERE api_keys.id = v.id AND (api_keys.last_used_at IS NULL OR api_keys.last_used_at < v.t)`,
        [used.map((u) => u[0]), used.map((u) => u[1])],
      );
    }
  } catch (err) {
    ok = false;
    buffer.unshift(...batch);
    for (const [id, t] of used) if (!lastUsed.has(id)) lastUsed.set(id, t);
    logger.error({ err: err.message, buffered: buffer.length }, 'failed to flush request logs');
  } finally {
    flushing = false;
  }
  if (ok && buffer.length >= BATCH) setImmediate(() => flush().catch(() => {}));
  if (dropped) { logger.warn({ dropped }, 'request logs dropped (buffer full)'); dropped = 0; }
}

function logError({ apiId = null, keyId = null, source, message, stack = null, statusCode = null, context = null }) {
  pool.query(
    'INSERT INTO error_logs (api_id, key_id, source, message, stack, status_code, context) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [apiId, keyId, source, String(message).slice(0, 2000), stack ? String(stack).slice(0, 8000) : null, statusCode, context ? JSON.stringify(context) : null],
  ).catch((err) => logger.error({ err: err.message }, 'failed to write error log'));
}

function start() {
  if (timer) return;
  timer = setInterval(() => flush().catch(() => {}), 2000);
  timer.unref();
}

async function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  for (let i = 0; i < 10 && (buffer.length || lastUsed.size); i++) {
    while (flushing) await new Promise((r) => setTimeout(r, 50));
    await flush();
  }
}

module.exports = { push, logError, start, stop, flush };
