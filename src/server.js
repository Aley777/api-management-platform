const config = require('./config');
const logger = require('./logger');
const app = require('./app');
const migrate = require('./migrate');
const { pool } = require('./db');
const redis = require('./redis');
const requestLogger = require('./services/requestLogger');
const retention = require('./jobs/retention');

async function main() {
  if (config.autoMigrate) await migrate();
  requestLogger.start();
  retention.start();

  const server = app.listen(config.port, '0.0.0.0', () => logger.info({ port: config.port, publicUrl: config.publicUrl }, 'server started'));
  // Longer than typical load balancer idle timeouts to avoid sporadic 502s
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    logger.info({ signal }, 'shutting down');
    const force = setTimeout(() => process.exit(1), 15_000);
    force.unref();
    server.close();
    retention.stop();
    await requestLogger.stop().catch(() => {});
    await pool.end().catch(() => {});
    redis.disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (err) => logger.error({ err: err && err.message }, 'unhandledRejection'));

main().catch((err) => {
  logger.fatal({ err: err.message }, 'failed to start');
  process.exit(1);
});
