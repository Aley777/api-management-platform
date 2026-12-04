const { Pool } = require('pg');
const config = require('./config');
const logger = require('./logger');

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: config.dbPoolMax,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 8_000,
});

pool.on('error', (err) => logger.error({ err: err.message }, 'postgres pool error'));
pool.on('connect', (client) => client.query("SET TIME ZONE 'UTC'").catch(() => {}));

module.exports = { pool, query: (text, params) => pool.query(text, params) };
