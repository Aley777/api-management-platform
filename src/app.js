const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const config = require('./config');
const { pool } = require('./db');
const redis = require('./redis');
const gateway = require('./gateway/gateway');
const { authenticate } = require('./middleware/auth');
const { platformLimit } = require('./middleware/platformLimit');
const { notFound, errorHandler } = require('./middleware/errorHandler');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);

app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      fontSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
    },
  },
  crossOriginEmbedderPolicy: false,
}));

// Liveness / readiness (Render health check uses /health)
app.get('/health', (req, res) => res.json({ status: 'ok' }));
app.get('/ready', async (req, res) => {
  const checks = {};
  try { await pool.query('SELECT 1'); checks.postgres = 'ok'; } catch { checks.postgres = 'down'; }
  try { checks.redis = (await redis.ping()) === 'PONG' ? 'ok' : 'down'; } catch { checks.redis = 'down'; }
  const healthy = Object.values(checks).every((v) => v === 'ok');
  res.status(healthy ? 200 : 503).json({ status: healthy ? 'ok' : 'degraded', checks });
});

// Gateway is mounted before body parsers: request bodies are streamed straight to the upstream.
app.use('/gateway', gateway);

app.use(require('./routes/docs'));

app.use('/api/v1', config.corsOrigins.length ? cors({ origin: config.corsOrigins, credentials: false }) : (req, res, next) => next());
app.use('/api/v1', express.json({ limit: '100kb' }));
app.use('/api/v1/auth', require('./routes/auth'));
app.use('/api/v1', authenticate, platformLimit({ name: 'mgmt', limit: 300, key: (req) => req.user.id }));
app.use('/api/v1', require('./routes/apis'));
app.use('/api/v1', require('./routes/keys'));
app.use('/api/v1', require('./routes/stats'));
app.use('/api/v1', require('./routes/logs'));

app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: config.isProd ? '1h' : 0 }));

app.use(notFound);
app.use(errorHandler);

module.exports = app;
