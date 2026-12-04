const { pool } = require('../db');
const config = require('../config');
const logger = require('../logger');

const LOCK_ID = 727275;
const BATCH = 10_000;

async function purge(client, table) {
  let total = 0;
  for (let i = 0; i < 50; i++) {
    const { rowCount } = await client.query(
      `DELETE FROM ${table} WHERE id IN (
         SELECT id FROM ${table} WHERE created_at < now() - make_interval(days => $1::int) ORDER BY id LIMIT ${BATCH})`,
      [config.logRetentionDays],
    );
    total += rowCount;
    if (rowCount < BATCH) break;
  }
  return total;
}

async function run() {
  const client = await pool.connect();
  try {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_ID]);
    if (!rows[0].ok) return;
    try {
      const requests = await purge(client, 'request_logs');
      const errors = await purge(client, 'error_logs');
      const { rowCount: tokens } = await client.query(
        "DELETE FROM refresh_tokens WHERE expires_at < now() - interval '7 days'");
      if (requests || errors || tokens) logger.info({ requests, errors, tokens }, 'retention cleanup');
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => {});
    }
  } catch (err) {
    logger.error({ err: err.message }, 'retention job failed');
  } finally {
    client.release();
  }
}

let interval = null;
function start() {
  setTimeout(() => run(), 30_000).unref();
  interval = setInterval(run, 6 * 60 * 60 * 1000);
  interval.unref();
}
function stop() { if (interval) clearInterval(interval); }

module.exports = { start, stop, run };
