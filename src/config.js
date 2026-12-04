require('dotenv').config();

const env = process.env.NODE_ENV || 'development';
const isProd = env === 'production';

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const bool = (v, d) => (v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));

function secret(name, devDefault) {
  const v = process.env[name];
  if (v && v.length >= 32) return v;
  if (isProd) throw new Error(`${name} must be set and at least 32 characters long`);
  return devDefault;
}

const port = num(process.env.PORT, 3000);

const config = {
  env,
  isProd,
  port,
  publicUrl: (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
  databaseUrl: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/apiplatform',
  databaseSsl: bool(process.env.DATABASE_SSL, false),
  dbPoolMax: num(process.env.DB_POOL_MAX, 10),
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
  trustProxy: /^\d+$/.test(process.env.TRUST_PROXY || '1') ? num(process.env.TRUST_PROXY, 1) : process.env.TRUST_PROXY,
  corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  autoMigrate: bool(process.env.AUTO_MIGRATE, true),
  allowRegistration: bool(process.env.ALLOW_REGISTRATION, true),
  allowPrivateUpstreams: bool(process.env.ALLOW_PRIVATE_UPSTREAMS, false),
  logLevel: process.env.LOG_LEVEL || 'info',
  logRetentionDays: num(process.env.LOG_RETENTION_DAYS, 30),
  maxApisPerUser: num(process.env.MAX_APIS_PER_USER, 20),
  maxKeysPerApi: num(process.env.MAX_KEYS_PER_API, 20),
  gatewayMaxBodyBytes: num(process.env.GATEWAY_MAX_BODY_BYTES, 1024 * 1024),
  gatewayFailOpen: bool(process.env.GATEWAY_FAIL_OPEN, true),
  badKeyLimitPerMinute: num(process.env.BAD_KEY_LIMIT_PER_MINUTE, 30),
  jwt: {
    accessSecret: secret('JWT_ACCESS_SECRET', 'dev-access-secret-dev-access-secret-0000'),
    refreshSecret: secret('JWT_REFRESH_SECRET', 'dev-refresh-secret-dev-refresh-secret-0000'),
    accessTtlSeconds: 15 * 60,
    refreshTtlDays: 30,
  },
};

module.exports = config;
